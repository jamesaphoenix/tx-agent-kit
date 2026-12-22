import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_API_PORT,
  DEFAULT_DEVTOOLS_MCP_PORT,
  LocalDoctor,
  LocalRuntimeLive,
  WorktreeState,
  devtoolsMcpUrlForPort,
  ensureWorktreeContext,
  repositoryIdentity,
  sharedPostgresContainerName,
} from "./index";

const exec = promisify(execFile);

const initTempRepo = async (prefix: string): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), prefix));
  await exec("git", ["init", "-b", "main", root]);
  await exec("git", ["-C", root, "config", "user.email", "test@example.test"]);
  await exec("git", ["-C", root, "config", "user.name", "Test"]);
  await writeFile(join(root, ".gitignore"), "state/\n.worktrees/\n");
  await exec("git", ["-C", root, "add", "."]);
  await exec("git", ["-C", root, "commit", "-m", "init"]);
  return root;
};

/** What `dev status` and `context show` print about a checkout. */
const status = (root: string) =>
  Effect.runPromise(
    LocalDoctor.use((doctor) => doctor.readStatusSnapshot(root)).pipe(
      Effect.provide(LocalRuntimeLive),
    ),
  );

describe("LocalDoctor", () => {
  it("runs read-only diagnostics without mutating worktree state", async () => {
    const root = await initTempRepo("local-runtime-doctor-");
    try {
      const report = await Effect.runPromise(
        Effect.gen(function* () {
          const doctor = yield* LocalDoctor;
          return yield* doctor.runDoctor(root);
        }).pipe(Effect.provide(LocalRuntimeLive)),
      );

      expect(report.ok).toBe(true);
      expect(report.root).toBe(root);
      expect(report.summary.fail).toBe(0);
      expect(report.summary.warn).toBeGreaterThan(0);
      expect(
        report.checks.find((c) => c.id === "worktree-context")?.status,
      ).toBe("warn");
      expect(
        report.checks.find((c) => c.id === "postgres-manifest")?.status,
      ).toBe("warn");
      expect(report.snapshot.seeded).toBe(false);

      // Verify state/ was NOT created on disk.
      await expect(readFile(join(root, "state/worktree.json"))).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports a stopped and a running stack without creating state or showing a password", async () => {
    const root = await initTempRepo("local-runtime-status-");
    try {
      const initial = await status(root);
      expect(initial.mode).toBe("local");
      expect(initial.postgresSchema).toBeNull();
      expect(initial.seeded).toBe(false);
      expect(initial.runtime).toBeNull();
      expect(initial.devtoolsMcpPort).toBeNull();
      expect(initial.devtoolsMcpUrl).toBeNull();

      await expect(readFile(join(root, "state/worktree.json"))).rejects.toThrow();

      await Effect.runPromise(
        WorktreeState.use((state) =>
          state.writeActiveRuntime(root, {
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
          }),
        ).pipe(Effect.provide(LocalRuntimeLive)),
      );

      const running = await status(root);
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

  it("keeps passwords out of the status of a stopped stack and of an older runtime.json", async () => {
    const root = await initTempRepo("local-runtime-redact-");
    try {
      const { schema, ports } = await ensureWorktreeContext(root);
      const identity = await repositoryIdentity(root);
      const password = "e".repeat(64);
      const url = (database: string, secret: string) =>
        `postgres://${schema}:${secret}@127.0.0.1:55432/${database}`;
      const urls = (secret: string) => ({
        CONTROL_DB: url("control_db", secret),
        SHARD_0: url("shard_0", secret),
        SHARD_1: url("shard_1", secret),
      });
      await writeFile(
        join(root, "state/worktree-postgres.json"),
        JSON.stringify({
          version: 2,
          container: sharedPostgresContainerName(identity.project),
          root: identity.root,
          schema,
          role: schema,
          urls: urls(password),
        }),
      );
      const stopped = await status(root);
      expect(stopped).toMatchObject({
        runtime: null,
        postgresSchema: schema,
        postgresUrls: urls("***"),
        devtoolsMcpPort: ports.devtoolsMcp,
        devtoolsMcpUrl: `http://127.0.0.1:${ports.devtoolsMcp}/mcp`,
      });
      expect(JSON.stringify(stopped)).not.toContain(password);

      await writeFile(
        join(root, "state/runtime.json"),
        JSON.stringify({
          version: 1,
          root,
          pid: process.pid,
          api: "http://127.0.0.1:4000",
          web: "http://localhost:3310",
          postgresUrls: { CONTROL_DB: url("control_db", password) },
        }),
      );
      const running = await status(root);
      expect(running.postgresUrls).toEqual({ CONTROL_DB: url("control_db", "***") });
      expect(JSON.stringify(running)).not.toContain(password);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
