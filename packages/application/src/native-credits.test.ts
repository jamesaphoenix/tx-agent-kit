import { readD1Migrations } from "@cloudflare/vitest-plugin";
import { Credits } from "@tx-agent-kit/credits";
import {
  dbLayer,
  provideScoped,
  type DomainError,
} from "@tx-agent-kit/runtime";
import { Effect, Layer } from "effect";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy } from "wrangler";
import { NativeTenantServices } from "./layers";

const tenantId = "tenant-native-credits";
let directory = "";
let proxy: Awaited<
  ReturnType<typeof getPlatformProxy<{ SHARD_0: D1Database }>>
>;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "native-credits-"));
  const configPath = join(directory, "wrangler.json");
  await writeFile(
    configPath,
    JSON.stringify({
      name: "native-credits",
      compatibility_date: "2026-09-30",
      d1_databases: [
        { binding: "SHARD_0", database_name: "shard", database_id: "shard" },
      ],
    }),
  );
  proxy = await getPlatformProxy<{ SHARD_0: D1Database }>({
    configPath,
    persist: { path: join(directory, "state") },
    remoteBindings: false,
  });
  const database = proxy.env.SHARD_0;
  const migrations = await readD1Migrations({
    migrationsDir: "./packages/db/migrations/d1/tenant",
    migrationsPattern: "packages/db/migrations/d1/tenant/**/migration.sql",
  });
  for (const migration of migrations)
    await database.batch(
      migration.queries.map((query) => database.prepare(query)),
    );
}, 60_000);

afterAll(async () => {
  await proxy?.dispose();
  if (directory) await rm(directory, { recursive: true, force: true });
});

/** Fails the next `batch` once `armed.fail` is set, as a dropped D1 connection would. */
const flakyBatch = (database: D1Database, armed: { fail: boolean }) =>
  new Proxy(database, {
    get(target, property) {
      if (property === "batch")
        return (statements: D1PreparedStatement[]) => {
          if (!armed.fail) return target.batch(statements);
          armed.fail = false;
          return Promise.reject(new Error("D1_ERROR: Network connection lost."));
        };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

type NativeServices = Layer.Success<typeof NativeTenantServices>;

const run = <A>(
  program: Effect.Effect<A, DomainError, NativeServices>,
  database: D1Database = proxy.env.SHARD_0,
) =>
  Effect.runPromise(
    provideScoped(
      program,
      NativeTenantServices.pipe(
        Layer.provide(dbLayer(database, database, tenantId)),
      ),
    ).pipe(Effect.result),
  );

const errorCode = <A>(
  result: Awaited<ReturnType<typeof run<A>>>,
): DomainError["code"] | "success" =>
  result._tag === "Failure" ? result.failure.code : "success";

let sequence = 0;
const uniqueId = (prefix: string) => `${prefix}-${++sequence}`;

const grant = (amount: number) =>
  run(Credits.use((credits) => credits.grant(uniqueId("grant"), amount)));

describe("credit reservations", () => {
  it("reports a dropped connection as unavailable, not as a conflict", async () => {
    await grant(100);
    const armed = { fail: true };
    const result = await run(
      Credits.use((credits) =>
        credits.reserveInternal(uniqueId("job"), 10, "native:rendering:x"),
      ),
      flakyBatch(proxy.env.SHARD_0, armed),
    );
    expect(errorCode(result)).toBe("unavailable");
  });

  it("still reports insufficient credits as a conflict", async () => {
    const result = await run(
      Credits.use((credits) =>
        credits.reserveInternal(uniqueId("job"), 1_000_000, "native:rendering:x"),
      ),
    );
    expect(errorCode(result)).toBe("conflict");
  });
});
