import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Cause, Context, Effect, Exit, Layer, Option } from "effect";
import { FetchHttpClient } from "effect/http";
import { describe, expect, it } from "vitest";
import {
  DevRuntime,
  LocalInfra,
  LocalSeed,
  LockError,
  ProcessSupervisor,
  ReadinessTimeoutError,
  WorktreeState,
  type DevelopmentRuntime,
  type LocalInfraService,
  type LocalSeedService,
  type ProcessSupervisorService,
  type WorktreeStateService,
} from "./index";

const override = <I, S extends object>(
  service: Context.Key<I, S>,
  patch: Partial<S>,
): Layer.Layer<I, never, I> =>
  Layer.effect(service, Effect.map(service, (live) => ({ ...live, ...patch })));

// Not LocalRuntimeLive: it contains DevRuntime.Live, and layers are memoised by reference, so
// the DevRuntime under test would be built once with the live services instead of the overrides.
const liveServices = Layer.mergeAll(LocalInfra.Live, LocalSeed.Live).pipe(
  Layer.provideMerge(Layer.mergeAll(WorktreeState.Live, ProcessSupervisor.Live)),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
);

describe("DevRuntime lock ordering & Node supervision", () => {
  it("acquires the directory lock before checking active runtime, seeding, building, or spawning Node processes", async () => {
    const root = await mkdtemp(join(tmpdir(), "local-runtime-dev-lock-"));
    try {
      const events: string[] = [];
      const spawnedLabels: string[] = [];

      const stateMock: Partial<WorktreeStateService> = {
        repositoryRoot: () => Effect.succeed(root),
        readExecutionConfiguration: () =>
          Effect.succeed({
            version: 1 as const,
            temporal: false,
            environments: {},
          }),
        readActiveRuntime: () => {
          events.push("readActiveRuntime");
          return Effect.succeed(Option.none());
        },
        writeActiveRuntime: () => Effect.void,
        removeActiveRuntime: () => Effect.void,
      };

      const infraMock: Partial<LocalInfraService> = {
        ensureWorktreeContext: () =>
          Effect.succeed({
            version: 1 as const,
            id: "a".repeat(24),
            project: "proj",
            root,
            primary: root,
            prefix: "tx-proj-aaaa",
            schema: `wt_${"a".repeat(24)}`,
            token: "b".repeat(64),
            ports: { api: 4000, web: 3310, dispatcher: 14311, devtoolsMcp: 4779 },
          }),
        configureLocalPostgresEnv: () => {
          events.push("configureLocalPostgresEnv");
          return Effect.succeed({
            CONTROL_DB: "postgres://wt_a:secret@127.0.0.1:55432/control_db",
            SHARD_0: "postgres://wt_a:secret@127.0.0.1:55432/shard_0",
            SHARD_1: "postgres://wt_a:secret@127.0.0.1:55432/shard_1",
          });
        },
        waitForLocalEndpoint: (url: string) => {
          events.push(`waitForLocalEndpoint:${url}`);
          return Effect.fail(
            new ReadinessTimeoutError({
              label: "local-endpoint",
              url,
              message: "Simulated readiness stop for lock-order test",
            }),
          );
        },
      };

      const seedMock: Partial<LocalSeedService> = {
        ensureLocalSecrets: () => {
          events.push("ensureLocalSecrets");
          return Effect.succeed({
            path: join(root, "state/postgres/dev.env"),
            authSecret: "a".repeat(64),
          });
        },
      };

      let failLock = false;
      const processMock: Partial<ProcessSupervisorService> = {
        acquireDirectoryLock: (dir: string) => {
          events.push(`acquireDirectoryLock:${dir.slice(root.length + 1)}`);
          if (failLock) {
            return Effect.fail(
              new LockError({
                target: dir,
                code: "ELOCKED",
                message: "Lock file is already being held",
              }),
            );
          }
          return Effect.void;
        },
        runCommand: (program: string, args: readonly string[]) => {
          events.push(`runCommand:${program} ${args.join(" ")}`);
          return Effect.void;
        },
        spawnSupervised: (label: string, program: string, args: readonly string[]) => {
          events.push(`spawnSupervised:${label}:${program} ${args[0] ?? ""}`);
          spawnedLabels.push(label);
          return Effect.succeed({
            label,
            pid: 12345,
            waitExit: Effect.never,
          });
        },
      };

      const layer = DevRuntime.Live.pipe(
        Layer.provide(
          Layer.mergeAll(
            override(WorktreeState, stateMock),
            override(LocalInfra, infraMock),
            override(LocalSeed, seedMock),
            override(ProcessSupervisor, processMock),
            NodeServices.layer,
          ),
        ),
        Layer.provide(liveServices),
      );

      const exit = await Effect.runPromiseExit(
        Effect.gen(function* () {
          const dev = yield* DevRuntime;
          return yield* dev.startDevRuntime({ root });
        }).pipe(Effect.provide(layer)),
      );

      expect(Exit.isFailure(exit)).toBe(true);
      expect(spawnedLabels).toEqual(["api", "web"]);
      expect(events).toEqual([
        "acquireDirectoryLock:state/dev",
        "readActiveRuntime",
        "ensureLocalSecrets",
        "runCommand:pnpm --silent cli dev seed --all",
        "configureLocalPostgresEnv",
        "acquireDirectoryLock:state",
        "runCommand:pnpm build",
        "spawnSupervised:api:pnpm exec",
        "spawnSupervised:web:pnpm --filter",
        "waitForLocalEndpoint:http://127.0.0.1:4000",
      ]);

      // Verify lock contention fails before seeding/building ever runs.
      events.length = 0;
      failLock = true;

      const contendedExit = await Effect.runPromiseExit(
        Effect.gen(function* () {
          const dev = yield* DevRuntime;
          return yield* dev.startDevRuntime({ root });
        }).pipe(Effect.provide(layer)),
      );

      expect(Exit.isFailure(contendedExit)).toBe(true);
      if (Exit.isFailure(contendedExit)) {
        expect(Cause.squash(contendedExit.cause)).toMatchObject({
          _tag: "LockError",
          code: "ELOCKED",
        });
      }
      expect(events).toEqual([
        "acquireDirectoryLock:state/dev",
        "readActiveRuntime",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("fails immediately when api exits during startup instead of waiting for the 45s endpoint timeout", async () => {
    const root = await mkdtemp(join(tmpdir(), "local-runtime-dev-crash-"));
    try {
      const stateMock: Partial<WorktreeStateService> = {
        repositoryRoot: () => Effect.succeed(root),
        readExecutionConfiguration: () =>
          Effect.succeed({
            version: 1 as const,
            temporal: false,
            environments: {},
          }),
        readActiveRuntime: () => Effect.succeed(Option.none()),
        writeActiveRuntime: () => Effect.void,
        removeActiveRuntime: () => Effect.void,
      };

      const infraMock: Partial<LocalInfraService> = {
        ensureWorktreeContext: () =>
          Effect.succeed({
            version: 1 as const,
            id: "a".repeat(24),
            project: "proj",
            root,
            primary: root,
            prefix: "tx-proj-aaaa",
            schema: `wt_${"a".repeat(24)}`,
            token: "b".repeat(64),
            ports: { api: 4000, web: 3310, dispatcher: 14311, devtoolsMcp: 4781 },
          }),
        configureLocalPostgresEnv: () =>
          Effect.succeed({
            CONTROL_DB: "postgres://wt_a:secret@127.0.0.1:55432/control_db",
            SHARD_0: "postgres://wt_a:secret@127.0.0.1:55432/shard_0",
            SHARD_1: "postgres://wt_a:secret@127.0.0.1:55432/shard_1",
          }),
        // Never resolves: if DevRuntime did not race against apiProc.waitExit this test would hang.
        waitForLocalEndpoint: () => Effect.never,
      };

      const seedMock: Partial<LocalSeedService> = {
        ensureLocalSecrets: () =>
          Effect.succeed({
            path: join(root, "state/postgres/dev.env"),
            authSecret: "a".repeat(64),
          }),
      };

      const processMock: Partial<ProcessSupervisorService> = {
        acquireDirectoryLock: () => Effect.void,
        runCommand: () => Effect.void,
        spawnSupervised: (label: string) =>
          Effect.succeed({
            label,
            pid: 12345,
            waitExit: label === "api" ? Effect.succeed(1) : Effect.never,
          }),
      };

      const layer = DevRuntime.Live.pipe(
        Layer.provide(
          Layer.mergeAll(
            override(WorktreeState, stateMock),
            override(LocalInfra, infraMock),
            override(LocalSeed, seedMock),
            override(ProcessSupervisor, processMock),
            NodeServices.layer,
          ),
        ),
        Layer.provide(liveServices),
      );

      const startedAt = Date.now();
      const exit = await Effect.runPromiseExit(
        Effect.gen(function* () {
          const dev = yield* DevRuntime;
          return yield* dev.startDevRuntime({ root, skipSeed: true });
        }).pipe(Effect.provide(layer)),
      );
      const elapsedMs = Date.now() - startedAt;

      expect(Exit.isFailure(exit)).toBe(true);
      expect(elapsedMs).toBeLessThan(5_000);
      if (Exit.isFailure(exit)) {
        expect(Cause.squash(exit.cause)).toMatchObject({
          _tag: "ProcessFailedError",
          program: "api",
          exitCode: 1,
        });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("uses lock-allocated devtoolsMcp port and writes password-redacted postgresUrls to runtime manifest", async () => {
    const root = await mkdtemp(join(tmpdir(), "local-runtime-dev-manifest-"));
    try {
      let writtenRuntime: DevelopmentRuntime | undefined;
      let capturedApiEnv: Readonly<Record<string, string>> | undefined;
      let capturedWebEnv: Readonly<Record<string, string>> | undefined;

      const stateMock: Partial<WorktreeStateService> = {
        repositoryRoot: () => Effect.succeed(root),
        readExecutionConfiguration: () =>
          Effect.succeed({
            version: 1 as const,
            temporal: false,
            environments: {},
          }),
        readActiveRuntime: () => Effect.succeed(Option.none()),
        writeActiveRuntime: (_r: string, runtime: DevelopmentRuntime) =>
          Effect.sync(() => {
            writtenRuntime = runtime;
          }),
        removeActiveRuntime: () => Effect.void,
      };

      const infraMock: Partial<LocalInfraService> = {
        ensureWorktreeContext: () =>
          Effect.succeed({
            version: 1 as const,
            id: "a".repeat(24),
            project: "proj",
            root,
            primary: root,
            prefix: "tx-proj-aaaa",
            schema: `wt_${"a".repeat(24)}`,
            token: "b".repeat(64),
            ports: { api: 4000, web: 3310, dispatcher: 14311, devtoolsMcp: 4789 },
          }),
        configureLocalPostgresEnv: () =>
          Effect.succeed({
            CONTROL_DB: "postgres://wt_a:supersecretpw@127.0.0.1:55432/control_db",
            SHARD_0: "postgres://wt_a:supersecretpw@127.0.0.1:55432/shard_0",
            SHARD_1: "postgres://wt_a:supersecretpw@127.0.0.1:55432/shard_1",
          }),
        waitForLocalEndpoint: () => Effect.void,
      };

      const seedMock: Partial<LocalSeedService> = {
        ensureLocalSecrets: () =>
          Effect.succeed({
            path: join(root, "state/postgres/dev.env"),
            authSecret: "a".repeat(64),
          }),
      };

      const processMock: Partial<ProcessSupervisorService> = {
        acquireDirectoryLock: () => Effect.void,
        runCommand: () => Effect.void,
        spawnSupervised: (
          label: string,
          _program: string,
          _args: readonly string[],
          opts?: { readonly env?: Readonly<Record<string, string>> | undefined },
        ) =>
          Effect.sync(() => {
            if (label === "api") {
              capturedApiEnv = opts?.env;
            }
            if (label === "web") {
              capturedWebEnv = opts?.env;
            }
            return {
              label,
              pid: 12345,
              // Clean exit code 0 after manifest is written so startDevRuntime finishes cleanly.
              waitExit:
                label === "web"
                  ? Effect.sleep("20 millis").pipe(Effect.as(0))
                  : Effect.never,
            };
          }),
      };

      const layer = DevRuntime.Live.pipe(
        Layer.provide(
          Layer.mergeAll(
            override(WorktreeState, stateMock),
            override(LocalInfra, infraMock),
            override(LocalSeed, seedMock),
            override(ProcessSupervisor, processMock),
            NodeServices.layer,
          ),
        ),
        Layer.provide(liveServices),
      );

      await Effect.runPromise(
        Effect.gen(function* () {
          const dev = yield* DevRuntime;
          return yield* dev.startDevRuntime({ root, skipSeed: true });
        }).pipe(Effect.provide(layer)),
      );

      expect(capturedWebEnv?.EFFECT_UI_DEVTOOLS_PORT).toBe("4789");
      expect(capturedApiEnv?.POSTGRES_CONTROL_DB_URL).toBe(
        "postgres://wt_a:supersecretpw@127.0.0.1:55432/control_db",
      );
      expect(capturedApiEnv?.CONTROL_DATABASE_URL).toBe(
        "postgres://wt_a:supersecretpw@127.0.0.1:55432/control_db",
      );
      expect(capturedApiEnv?.SHARD_0_DATABASE_URL).toBe(
        "postgres://wt_a:supersecretpw@127.0.0.1:55432/shard_0",
      );
      expect(capturedApiEnv?.SHARD_1_DATABASE_URL).toBe(
        "postgres://wt_a:supersecretpw@127.0.0.1:55432/shard_1",
      );
      expect(writtenRuntime?.devtoolsMcpPort).toBe(4789);
      expect(writtenRuntime?.devtoolsMcpUrl).toBe("http://127.0.0.1:4789/mcp");
      expect(writtenRuntime?.postgresUrls).toEqual({
        CONTROL_DB: "postgres://wt_a:***@127.0.0.1:55432/control_db",
        SHARD_0: "postgres://wt_a:***@127.0.0.1:55432/shard_0",
        SHARD_1: "postgres://wt_a:***@127.0.0.1:55432/shard_1",
      });
      expect(JSON.stringify(writtenRuntime)).not.toContain("supersecretpw");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("fails immediately when web or worker exits during startup instead of waiting for endpoint timeout", async () => {
    const root = await mkdtemp(join(tmpdir(), "local-runtime-dev-web-crash-"));
    try {
      const stateMock: Partial<WorktreeStateService> = {
        repositoryRoot: () => Effect.succeed(root),
        readExecutionConfiguration: () =>
          Effect.succeed({
            version: 1 as const,
            temporal: false,
            environments: {},
          }),
        readActiveRuntime: () => Effect.succeed(Option.none()),
        writeActiveRuntime: () => Effect.void,
        removeActiveRuntime: () => Effect.void,
      };

      const infraMock: Partial<LocalInfraService> = {
        ensureWorktreeContext: () =>
          Effect.succeed({
            version: 1 as const,
            id: "a".repeat(24),
            project: "proj",
            root,
            primary: root,
            prefix: "tx-proj-aaaa",
            schema: `wt_${"a".repeat(24)}`,
            token: "b".repeat(64),
            ports: { api: 4000, web: 3310, dispatcher: 14311, devtoolsMcp: 4791 },
          }),
        configureLocalPostgresEnv: () =>
          Effect.succeed({
            CONTROL_DB: "postgres://wt_a:secret@127.0.0.1:55432/control_db",
            SHARD_0: "postgres://wt_a:secret@127.0.0.1:55432/shard_0",
            SHARD_1: "postgres://wt_a:secret@127.0.0.1:55432/shard_1",
          }),
        waitForLocalEndpoint: () => Effect.never,
      };

      const seedMock: Partial<LocalSeedService> = {
        ensureLocalSecrets: () =>
          Effect.succeed({
            path: join(root, "state/postgres/dev.env"),
            authSecret: "a".repeat(64),
          }),
      };

      const processMock: Partial<ProcessSupervisorService> = {
        acquireDirectoryLock: () => Effect.void,
        runCommand: () => Effect.void,
        spawnSupervised: (label: string) =>
          Effect.succeed({
            label,
            pid: 12345,
            waitExit: label === "web" ? Effect.succeed(2) : Effect.never,
          }),
      };

      const layer = DevRuntime.Live.pipe(
        Layer.provide(
          Layer.mergeAll(
            override(WorktreeState, stateMock),
            override(LocalInfra, infraMock),
            override(LocalSeed, seedMock),
            override(ProcessSupervisor, processMock),
            NodeServices.layer,
          ),
        ),
        Layer.provide(liveServices),
      );

      const startedAt = Date.now();
      const exit = await Effect.runPromiseExit(
        Effect.gen(function* () {
          const dev = yield* DevRuntime;
          return yield* dev.startDevRuntime({ root, skipSeed: true });
        }).pipe(Effect.provide(layer)),
      );
      const elapsedMs = Date.now() - startedAt;

      expect(Exit.isFailure(exit)).toBe(true);
      expect(elapsedMs).toBeLessThan(5_000);
      if (Exit.isFailure(exit)) {
        expect(Cause.squash(exit.cause)).toMatchObject({
          _tag: "ProcessFailedError",
          program: "web",
          exitCode: 2,
        });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
