import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_API_PORT,
  DEFAULT_DEVTOOLS_MCP_PORT,
  LocalInfra,
  LocalRuntimeLive,
  WorktreeState,
  availablePort,
  devtoolsMcpUrlForPort,
  redactDatabaseUrl,
  redactDatabaseUrlsInText,
  sharedPostgresContainerName,
  worktreeSuffix,
} from "./index";

const runLocal = <A, E>(
  effect: Effect.Effect<A, E, WorktreeState | LocalInfra>,
) => Effect.runPromise(effect.pipe(Effect.provide(LocalRuntimeLive)));

const initTempRepo = async (prefix: string): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const exec = promisify(execFile);
  await exec("git", ["init", "-b", "main", dir]);
  await exec("git", ["-C", dir, "config", "user.email", "test@example.test"]);
  await exec("git", ["-C", dir, "config", "user.name", "Test"]);
  await writeFile(join(dir, ".gitignore"), "state/\n.worktrees/\n");
  await exec("git", ["-C", dir, "add", "."]);
  await exec("git", ["-C", dir, "commit", "-m", "init"]);
  return dir;
};

describe("WorktreeState", () => {
  it("computes deterministic worktree suffixes and allocates available ports", async () => {
    expect(worktreeSuffix("/tmp/a")).toBe(worktreeSuffix("/tmp/a"));
    expect(worktreeSuffix("/tmp/a")).not.toBe(worktreeSuffix("/tmp/b"));
    expect(worktreeSuffix("/tmp/a")).toMatch(/^[a-f0-9]{10}$/);

    const port = await Effect.runPromise(availablePort(0));
    expect(port).toBeGreaterThan(1023);
  });

  it("readStatusSnapshot is strictly read-only and exposes Node runtime + DevTools MCP metadata", async () => {
    const root = await initTempRepo("local-runtime-status-");
    try {
      const initial = await runLocal(
        Effect.gen(function* () {
          const state = yield* WorktreeState;
          return yield* state.readStatusSnapshot(root, "owner");
        }),
      );
      expect(initial.mode).toBe("local");
      expect(initial.postgresSchema).toBeNull();
      expect(initial.seeded).toBe(false);
      expect(initial.runtime).toBeNull();
      expect(initial.devtoolsMcpPort).toBeNull();
      expect(initial.devtoolsMcpUrl).toBeNull();

      // Confirm state/ directory was NOT created by readStatusSnapshot
      await expect(readFile(join(root, "state/worktree.json"))).rejects.toThrow();

      // Write a runtime manifest with DevTools MCP endpoint and confirm readStatusSnapshot exposes it
      await runLocal(
        Effect.gen(function* () {
          const state = yield* WorktreeState;
          yield* state.writeActiveRuntime(root, {
            version: 1,
            root,
            pid: process.pid,
            worktreeId: "a".repeat(24),
            api: `http://127.0.0.1:${DEFAULT_API_PORT}`,
            web: "http://localhost:3310",
            apiUrl: `http://127.0.0.1:${DEFAULT_API_PORT}`,
            webUrl: "http://localhost:3310",
            startedAt: "2026-12-19T12:00:00.000Z",
            devtoolsMcpPort: DEFAULT_DEVTOOLS_MCP_PORT,
            devtoolsMcpUrl: devtoolsMcpUrlForPort(DEFAULT_DEVTOOLS_MCP_PORT),
            dbSchema: "wt_test",
            postgresUrls: {
              CONTROL_DB: "postgres://wt_test:secret@127.0.0.1:55432/control_db",
              SHARD_0: "postgres://wt_test:secret@127.0.0.1:55432/shard_0",
              SHARD_1: "postgres://wt_test:secret@127.0.0.1:55432/shard_1",
            },
            workers: ["api", "worker"],
          });
        }),
      );

      const running = await runLocal(
        Effect.gen(function* () {
          const state = yield* WorktreeState;
          return yield* state.readStatusSnapshot(root, "owner");
        }),
      );
      expect(running.apiUrl).toBe(`http://127.0.0.1:${DEFAULT_API_PORT}`);
      expect(running.webUrl).toBe("http://localhost:3310");
      expect(running.devtoolsMcpPort).toBe(4774);
      expect(running.devtoolsMcpUrl).toBe("http://127.0.0.1:4774/mcp");
      expect(running.postgresSchema).toBe("wt_test");
      expect(running.worktreeId).toBe("a".repeat(24));
      expect(running.workers).toEqual(["api", "worker"]);
      expect(running.seeded).toBe(false);
      expect(running.postgresUrls).toEqual({
        CONTROL_DB: "postgres://wt_test:***@127.0.0.1:55432/control_db",
        SHARD_0: "postgres://wt_test:***@127.0.0.1:55432/shard_0",
        SHARD_1: "postgres://wt_test:***@127.0.0.1:55432/shard_1",
      });

      // Confirm plaintext Postgres role password is NEVER persisted in state/runtime.json or emitted in snapshot.
      const rawRuntimeJson = await readFile(join(root, "state/runtime.json"), "utf8");
      expect(rawRuntimeJson).not.toContain("secret");
      expect(rawRuntimeJson).toContain("postgres://wt_test:***@127.0.0.1:55432/control_db");
      expect(JSON.stringify(running)).not.toContain("secret");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("redacts Postgres passwords in redactDatabaseUrl, legacy runtime.json, and stopped worktree-postgres.json snapshots", async () => {
    expect(
      redactDatabaseUrl("postgres://wt_abc:supersecret@127.0.0.1:5432/control_db"),
    ).toBe("postgres://wt_abc:***@127.0.0.1:5432/control_db");
    expect(redactDatabaseUrl("postgres://wt_abc@127.0.0.1:5432/control_db")).toBe(
      "postgres://wt_abc@127.0.0.1:5432/control_db",
    );
    expect(
      redactDatabaseUrl("postgresql://app:my@secret123@db.internal:5432/prod"),
    ).toBe("postgresql://app:***@db.internal:5432/prod");
    expect(
      redactDatabaseUrl("postgres://:secret123@db.internal:5432/prod"),
    ).toBe("postgres://:***@db.internal:5432/prod");
    expect(
      redactDatabaseUrlsInText(
        "connect failed: postgresql://app:my@secret123@db.internal:5432/prod, postgres://:pw2@db:5432/s0, host=db password='my secret' password=\"other\\\"pw\" password=plainpw",
      ),
    ).toBe(
      "connect failed: postgresql://app:***@db.internal:5432/prod, postgres://:***@db:5432/s0, host=db password=*** password=*** password=***",
    );

    const root = await initTempRepo("local-runtime-redact-");
    try {
      const identity = await runLocal(
        Effect.gen(function* () {
          const state = yield* WorktreeState;
          return yield* state.repositoryIdentity(root);
        }),
      );
      const id = "f".repeat(24);
      const schema = `wt_${id}`;
      const password = "e".repeat(64);
      const token = "d".repeat(64);
      const container = sharedPostgresContainerName(identity.project);

      await mkdir(join(root, "state"), { recursive: true });
      await writeFile(
        join(root, "state/worktree.json"),
        JSON.stringify({
          version: 1,
          id,
          project: identity.project,
          root: identity.root,
          primary: identity.primary,
          prefix: `tx-${identity.project}-${id}`,
          schema,
          token,
          ports: { api: 4000, web: 3310, dispatcher: 14311, devtoolsMcp: 4775 },
        }),
      );
      await writeFile(
        join(root, "state/worktree-postgres.json"),
        JSON.stringify({
          version: 2,
          container,
          root: identity.root,
          schema,
          role: schema,
          urls: {
            CONTROL_DB: `postgres://${schema}:${password}@127.0.0.1:55432/control_db`,
            SHARD_0: `postgres://${schema}:${password}@127.0.0.1:55432/shard_0`,
            SHARD_1: `postgres://${schema}:${password}@127.0.0.1:55432/shard_1`,
          },
        }),
      );

      // Stopped snapshot must still expose top-level redacted postgresUrls and zero plaintext password.
      const stopped = await runLocal(
        Effect.gen(function* () {
          const state = yield* WorktreeState;
          return yield* state.readStatusSnapshot(root, "owner");
        }),
      );
      expect(stopped.runtime).toBeNull();
      expect(stopped.devtoolsMcpPort).toBe(4775);
      expect(stopped.devtoolsMcpUrl).toBe("http://127.0.0.1:4775/mcp");
      expect(stopped.postgresUrls).toEqual({
        CONTROL_DB: `postgres://${schema}:***@127.0.0.1:55432/control_db`,
        SHARD_0: `postgres://${schema}:***@127.0.0.1:55432/shard_0`,
        SHARD_1: `postgres://${schema}:***@127.0.0.1:55432/shard_1`,
      });
      expect(JSON.stringify(stopped)).not.toContain(password);

      // Even a hand-written legacy runtime.json with a plaintext password is redacted on read.
      await writeFile(
        join(root, "state/runtime.json"),
        JSON.stringify({
          version: 1,
          root: identity.root,
          pid: process.pid,
          api: "http://127.0.0.1:4000",
          web: "http://localhost:3310",
          postgresUrls: {
            CONTROL_DB: `postgres://${schema}:${password}@127.0.0.1:55432/control_db`,
          },
        }),
      );
      const fromLegacy = await runLocal(
        Effect.gen(function* () {
          const state = yield* WorktreeState;
          return yield* state.readStatusSnapshot(root, "owner");
        }),
      );
      expect(JSON.stringify(fromLegacy)).not.toContain(password);
      expect(fromLegacy.postgresUrls?.CONTROL_DB).toBe(
        `postgres://${schema}:***@127.0.0.1:55432/control_db`,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("supports legacy runtime.json manifests without optional devtools fields and ignores stale PIDs", async () => {
    const root = await initTempRepo("local-runtime-legacy-");
    try {
      await mkdir(join(root, "state"), { recursive: true });
      await writeFile(
        join(root, "state/runtime.json"),
        JSON.stringify({
          root,
          pid: process.pid,
          api: "http://127.0.0.1:4000",
          web: "http://localhost:3310",
        }),
      );
      const live = await runLocal(
        Effect.gen(function* () {
          const state = yield* WorktreeState;
          return yield* state.readActiveRuntime(root);
        }),
      );
      expect(Option.isSome(live)).toBe(true);

      // Write an unreachable PID (999999) and verify readActiveRuntime returns None
      await writeFile(
        join(root, "state/runtime.json"),
        JSON.stringify({
          root,
          pid: 999999,
          api: "http://127.0.0.1:4000",
          web: "http://localhost:3310",
        }),
      );
      const stale = await runLocal(
        Effect.gen(function* () {
          const state = yield* WorktreeState;
          return yield* state.readActiveRuntime(root);
        }),
      );
      expect(Option.isNone(stale)).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("redacts libpq passwords linearly without catastrophic backtracking on unclosed backslash runs", () => {
    expect(
      redactDatabaseUrlsInText(
        "connect failed: host=db.internal password='escaped\\'secret' user=app",
      ),
    ).toBe("connect failed: host=db.internal password=*** user=app");

    const adversarial = `password='${"\\".repeat(10_000)} `;
    const started = performance.now();
    const result = redactDatabaseUrlsInText(adversarial);
    expect(performance.now() - started).toBeLessThan(200);
    expect(result).toBe(adversarial);
  });

  it("allocates worktree context and rejects copied ownership", async () => {
    const root = await initTempRepo("local-runtime-owner-");
    const other = await initTempRepo("local-runtime-other-");
    try {
      const ctx = await runLocal(
        Effect.gen(function* () {
          const infra = yield* LocalInfra;
          return yield* infra.ensureWorktreeContext(root);
        }),
      );
      expect(ctx.version).toBe(1);
      expect(ctx.schema).toBe(`wt_${ctx.id}`);
      expect(ctx.ports.api).toBeGreaterThanOrEqual(1024);
      expect(ctx.ports.devtoolsMcp).toBeGreaterThanOrEqual(1024);

      await mkdir(join(other, "state"), { recursive: true });
      await writeFile(
        join(other, "state/worktree.json"),
        await readFile(join(root, "state/worktree.json"), "utf8"),
      );
      const exit = await Effect.runPromiseExit(
        Effect.gen(function* () {
          const state = yield* WorktreeState;
          return yield* state.readWorktreeContext(other);
        }).pipe(Effect.provide(LocalRuntimeLive)),
      );
      expect(exit._tag).toBe("Failure");
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(other, { recursive: true, force: true });
    }
  });

  // spawner.string collects stdout without checking the exit code, so a failed git command
  // returned "" and repositoryRoot succeeded with an empty path outside any repository.
  it("fails repositoryRoot outside a git repository, with git's own message", async () => {
    const dir = await mkdtemp(join(tmpdir(), "local-runtime-no-repo-"));
    try {
      const exit = await Effect.runPromiseExit(
        Effect.gen(function* () {
          const state = yield* WorktreeState;
          return yield* state.repositoryRoot(dir);
        }).pipe(Effect.provide(LocalRuntimeLive)),
      );
      expect(exit._tag).toBe("Failure");
      expect(JSON.stringify(exit)).toMatch(/not a git repository/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
