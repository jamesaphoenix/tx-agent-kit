import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect, promisify } from "node:util";
import { Effect, Option } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LocalDatabase,
  LocalServicesLive,
  ensureWorktreeContext,
  repositoryIdentity,
  sharedPostgresContainerName,
  type LocalDatabaseService,
} from "./index";

const exec = promisify(execFile);
const run = <A, E>(use: (database: LocalDatabaseService) => Effect.Effect<A, E>) =>
  Effect.runPromise(LocalDatabase.use(use).pipe(Effect.provide(LocalServicesLive)));

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

const password = "b".repeat(64);
const address = (login: string, database = "") =>
  `postgres://${login}:${password}@127.0.0.1:1${database}`;

const writeJson = (file: string, value: object) => writeFile(file, JSON.stringify(value));

/** A checkout with the files a finished setup leaves. Nothing listens at its address. */
const worktree = async () => {
  const root = await mkdtemp(join(tmpdir(), "local-runtime-database-"));
  roots.push(root);
  await exec("git", ["init", "-b", "main", root]);
  const context = await ensureWorktreeContext(root);
  const { shared, primary, project } = await repositoryIdentity(root);
  const container = sharedPostgresContainerName(project);
  const own = {
    version: 2,
    container,
    root: context.root,
    schema: context.schema,
    role: context.schema,
    urls: {
      CONTROL_DB: address(context.schema, "/control_db"),
      SHARD_0: address(context.schema, "/shard_0"),
      SHARD_1: address(context.schema, "/shard_1"),
    },
  };
  const sharedFile = join(shared, "postgres.json");
  const ownFile = join(root, "state/worktree-postgres.json");
  await writeJson(sharedFile, { container, root: primary, project, base: address("postgres") });
  await writeJson(ownFile, own);
  return { root, own, ownFile, sharedFile, label: `${project}:${primary}` };
};

/** Puts a `docker` first in PATH that prints this label and records how it was called. */
const fakeDocker = async (root: string, label: string) => {
  const bin = join(root, "bin");
  await mkdir(bin);
  await writeFile(
    join(bin, "docker"),
    `#!/bin/sh\necho "$1" >> "${bin}/calls"\necho "${label}"\n`,
    { mode: 0o755 },
  );
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  return () => readFile(join(bin, "calls"), "utf8");
};

describe("this worktree's descriptor", () => {
  it("is accepted only when every part belongs to this worktree", async () => {
    const { root, own, ownFile } = await worktree();
    expect(await run((database) => database.readWorktreeDatabase(root))).toEqual(
      Option.some(own),
    );
    for (const change of [
      { root: "/another/checkout" },
      { schema: `wt_${"0".repeat(24)}` },
      { role: "postgres" },
      { container: "another-container" },
      { urls: { ...own.urls, SHARD_0: address("postgres", "/shard_0") } },
      { urls: { ...own.urls, SHARD_1: "postgres://db.example.com/shard_1" } },
      { urls: { CONTROL_DB: own.urls.CONTROL_DB } },
    ]) {
      await writeJson(ownFile, { ...own, ...change });
      await expect(
        run((database) => database.readWorktreeDatabase(root)),
      ).rejects.toThrow("Invalid worktree database ownership");
    }
  });

  it("from an older version is kept, with a way to go on", async () => {
    const { root, own, ownFile } = await worktree();
    await writeJson(ownFile, { ...own, version: 1 });
    await expect(
      run((database) => database.ensureWorktreeDatabase(root)),
    ).rejects.toThrow("Legacy Postgres data retained");
  });

  it("gives the scripts their connection URLs", async () => {
    const { root, own, ownFile } = await worktree();
    const expected = {
      CONTROL_DATABASE_URL: own.urls.CONTROL_DB,
      POSTGRES_CONTROL_DB_URL: own.urls.CONTROL_DB,
      SHARD_0_DATABASE_URL: own.urls.SHARD_0,
      POSTGRES_SHARD_0_URL: own.urls.SHARD_0,
      SHARD_1_DATABASE_URL: own.urls.SHARD_1,
      POSTGRES_SHARD_1_URL: own.urls.SHARD_1,
    };
    const names = Object.keys(expected);
    for (const name of names) vi.stubEnv(name, "postgres://inherited");
    expect(
      await run((database) => database.configureLocalDatabaseEnv(root)),
    ).toEqual(own.urls);
    expect(names.map((name) => process.env[name])).toEqual(
      Object.values(expected),
    );

    await rm(ownFile);
    await expect(
      run((database) => database.configureLocalDatabaseEnv(root)),
    ).rejects.toThrow("Run pnpm infra:ensure");
  });

  it("shows up in dev doctor, without its password", async () => {
    const { root, ownFile } = await worktree();
    const check = async () => {
      const checks = await run((database) => database.checkWorktreeDatabase(root));
      expect(JSON.stringify(checks)).not.toContain(password);
      return checks.map(({ id, status }) => ({ id, status }));
    };
    expect(await check()).toEqual([
      { id: "postgres-manifest", status: "pass" },
      { id: "postgres-connectivity", status: "warn" },
    ]);
    await writeFile(ownFile, "{");
    expect(await check()).toEqual([{ id: "postgres-manifest", status: "fail" }]);
    await rm(ownFile);
    expect(await check()).toEqual([{ id: "postgres-manifest", status: "warn" }]);
  });
});

describe("the shared server", () => {
  const changes = {
    ensure: (root: string) => run((database) => database.ensureWorktreeDatabase(root)),
    reset: (root: string) => run((database) => database.resetWorktreeDatabase(root)),
    remove: (root: string) => run((database) => database.removeWorktreeDatabase(root)),
    stop: (root: string) => run((database) => database.stopSharedDatabase(root)),
  };

  it.each(["ensure", "reset", "remove", "stop"] as const)(
    "is left alone by %s when its container belongs to something else",
    async (name) => {
      const { root } = await worktree();
      const calls = await fakeDocker(root, "another-project");
      await expect(changes[name](root)).rejects.toThrow(
        "Shared Postgres ownership mismatch",
      );
      expect(await calls()).toBe("inspect\n");
    },
  );

  it("is left alone when its descriptor names another address", async () => {
    const { root, sharedFile } = await worktree();
    const server = await readFile(sharedFile, "utf8");
    await writeFile(sharedFile, server.replace("127.0.0.1", "db.example.com"));
    for (const change of Object.values(changes))
      await expect(change(root)).rejects.toThrow(
        "Invalid shared Postgres origin ownership",
      );
  });

  it("must be set up before a reset, but not before a stop", async () => {
    const { root, sharedFile } = await worktree();
    await rm(sharedFile);
    await expect(changes.reset(root)).rejects.toThrow(
      "Shared Postgres descriptor is missing; run pnpm infra:ensure first.",
    );
    await changes.stop(root);
  });

  it("keeps its password out of errors", async () => {
    const { root, label } = await worktree();
    await fakeDocker(root, label);
    const error = await run((database) =>
      Effect.flip(database.resetWorktreeDatabase(root)),
    );
    expect(error).toMatchObject({ details: "ECONNREFUSED" });
    expect(inspect(error, { depth: 10 })).not.toContain(password);
  });
});
