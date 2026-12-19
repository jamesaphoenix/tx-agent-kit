import { connect, shardBindings } from "@tx-agent-kit/runtime";
import { Tenancy } from "@tx-agent-kit/tenancy";
import { tenantLocations } from "./schema.internal";
import { env } from "@tx-agent-kit/runtime/testing";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { expect, it } from "vitest";
it("persists placement and keeps it stable as bindings or proposed assignments change", async () => {
  const tenantId = crypto.randomUUID();
  const bindings = shardBindings(env);
  const run = <A, E>(fn: (s: typeof Tenancy.Service) => Effect.Effect<A, E>) =>
    Effect.runPromise(
      Effect.flatMap(Tenancy, fn).pipe(
        Effect.provide(Tenancy.live(env.CONTROL_DB, bindings)),
      ),
    );
  await run((s) => s.place(tenantId, "shard-1"));
  await run((s) => s.place(tenantId, "shard-0"));
  expect((await run((s) => s.resolve(tenantId))).placement.databaseId).toBe(
    "shard-1",
  );
  const withCapacity = await Effect.runPromise(
    Effect.flatMap(Tenancy, (s) => s.resolve(tenantId)).pipe(
      Effect.provide(
        Tenancy.live(env.CONTROL_DB, { ...bindings, "shard-2": env.SHARD_0 }),
      ),
    ),
  );
  expect(withCapacity.placement.databaseId).toBe("shard-1");
  await connect(env.CONTROL_DB)
    .update(tenantLocations)
    .set({ state: "moving" })
    .where(eq(tenantLocations.tenantId, tenantId));
  await expect(run((s) => s.resolve(tenantId))).rejects.toThrow();
});
it("fails closed for an unknown tenant or unbound database", async () => {
  const tenantId = crypto.randomUUID();
  const run = () =>
    Effect.runPromise(
      Effect.flatMap(Tenancy, (s) => s.resolve(tenantId)).pipe(
        Effect.provide(Tenancy.live(env.CONTROL_DB, shardBindings(env))),
      ),
    );
  await expect(run()).rejects.toThrow();
  await connect(env.CONTROL_DB)
    .insert(tenantLocations)
    .values({ tenantId, databaseId: "missing", createdAt: Date.now() });
  await expect(run()).rejects.toThrow();
});
