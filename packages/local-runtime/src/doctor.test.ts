import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { describe, expect, it } from "vitest";
import {
  LocalDoctor,
  LocalRuntimeLive,
  WorktreeState,
  sharedPostgresContainerName,
  type PostgresConnectivityProbe,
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

  it("reports Postgres connectivity diagnostics cleanly when worktree-postgres.json exists", async () => {
    const root = await initTempRepo("local-runtime-doctor-pg-");
    try {
      const probed: string[] = [];
      const probe: PostgresConnectivityProbe = (url) =>
        Effect.sync(() => {
          probed.push(url);
          return { ok: true as const };
        });

      const base = Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer);
      const stateLayer = WorktreeState.Live.pipe(Layer.provideMerge(base));
      const doctorLayer = LocalDoctor.makeLayer(probe).pipe(
        Layer.provideMerge(stateLayer),
      );

      const identity = await Effect.runPromise(
        Effect.gen(function* () {
          const state = yield* WorktreeState;
          return yield* state.repositoryIdentity(root);
        }).pipe(Effect.provide(doctorLayer)),
      );

      const id = "a".repeat(24);
      const schema = `wt_${id}`;
      const password = "b".repeat(64);
      const token = "c".repeat(64);
      const container = sharedPostgresContainerName(identity.project);

      await mkdir(join(root, "state/postgres"), { recursive: true });
      await writeFile(join(root, "state/postgres/dev.env"), "AUTH_SECRET=test\n");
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
          ports: { api: 4000, web: 3310, dispatcher: 14311 },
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

      const report = await Effect.runPromise(
        Effect.gen(function* () {
          const doctor = yield* LocalDoctor;
          return yield* doctor.runDoctor(root);
        }).pipe(Effect.provide(doctorLayer)),
      );

      expect(report.ok).toBe(true);
      expect(probed).toEqual([
        `postgres://${schema}:${password}@127.0.0.1:55432/control_db`,
      ]);
      expect(
        report.checks.find((c) => c.id === "postgres-connectivity")?.status,
      ).toBe("pass");
      expect(report.snapshot.postgresUrls).toEqual({
        CONTROL_DB: `postgres://${schema}:***@127.0.0.1:55432/control_db`,
        SHARD_0: `postgres://${schema}:***@127.0.0.1:55432/shard_0`,
        SHARD_1: `postgres://${schema}:***@127.0.0.1:55432/shard_1`,
      });
      expect(JSON.stringify(report)).not.toContain(password);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
