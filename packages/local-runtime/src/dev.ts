import { Context, Effect, FileSystem, Layer, Option, Path } from "effect";
import {
  LocalRuntimeError,
  LockError,
  ProcessFailedError,
  ReadinessTimeoutError,
  WorktreeOwnershipError,
} from "./errors.ts";
import { LocalInfra } from "./infra.ts";
import { ProcessSupervisor, type SupervisedProcess } from "./process.ts";
import { LocalSeed } from "./seed.ts";
import {
  DEFAULT_DEVTOOLS_MCP_PORT,
  WorktreeState,
  availablePort,
  devtoolsMcpUrlForPort,
  redactDatabaseUrls,
  type DevelopmentRuntime,
} from "./state.ts";

export interface StartDevRuntimeOptions {
  readonly root?: string | undefined;
  readonly skipSeed?: boolean | undefined;
  readonly withWorker?: boolean | undefined;
}

export interface DevRuntimeService {
  readonly startDevRuntime: (
    options?: StartDevRuntimeOptions,
  ) => Effect.Effect<
    void,
    | LocalRuntimeError
    | WorktreeOwnershipError
    | LockError
    | ProcessFailedError
    | ReadinessTimeoutError
  >;
}

export class DevRuntime extends Context.Service<
  DevRuntime,
  DevRuntimeService
>()("@tx-agent-kit/local-runtime/dev/DevRuntime") {
  static readonly Live = Layer.effect(
    this,
    Effect.gen(function* () {
      const state = yield* WorktreeState;
      const processes = yield* ProcessSupervisor;
      const infra = yield* LocalInfra;
      const seed = yield* LocalSeed;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const startDevRuntime = (
        options: StartDevRuntimeOptions = {},
      ): Effect.Effect<
        void,
        | LocalRuntimeError
        | WorktreeOwnershipError
        | LockError
        | ProcessFailedError
        | ReadinessTimeoutError
      > =>
        Effect.scoped(
          Effect.gen(function* () {
            const root = options.root ?? (yield* state.repositoryRoot());
            const context = yield* infra.ensureWorktreeContext(root);
            const execution = yield* state.readExecutionConfiguration(root);

            // Serialize concurrent `pnpm dev` launches before checking runtime,
            // seeding, or building. Uses a dedicated `state/dev` lock so the
            // child `cli dev seed` process can acquire and release `state`
            // without deadlocking against its parent.
            yield* processes
              .acquireDirectoryLock(path.join(root, "state/dev"), {
                staleMs: 10_000,
                timeoutMs: 1_000,
                unlockOnProcessExit: true,
              })
              .pipe(
                Effect.catchTag("LockError", (lockError) =>
                  Effect.gen(function* () {
                    const active = yield* state.readActiveRuntime(root);
                    if (Option.isSome(active)) {
                      return yield* new LocalRuntimeError({
                        code: "ALREADY_RUNNING",
                        message:
                          "This worktree already has an active development runtime.",
                      });
                    }
                    return yield* lockError;
                  }),
                ),
              );

            const active = yield* state.readActiveRuntime(root);
            if (Option.isSome(active)) {
              return yield* new LocalRuntimeError({
                code: "ALREADY_RUNNING",
                message:
                  "This worktree already has an active development runtime.",
              });
            }

            const secrets = yield* seed.ensureLocalSecrets(root);

            if (!options.skipSeed) {
              yield* processes.runCommand(
                "pnpm",
                ["--silent", "cli", "dev", "seed", "--all"],
                { cwd: root, stderrOnly: true },
              );
            }

            // Seeding (re)starts Postgres, which can change its port, so read the URLs afterwards.
            const postgresUrls = yield* infra.configureLocalPostgresEnv(root);

            yield* processes.acquireDirectoryLock(path.join(root, "state"), {
              staleMs: 10_000,
              timeoutMs: 10_000,
              unlockOnProcessExit: true,
            });

            const webIndexPath = path.join(root, "apps/web/dist/index.html");
            const webBuilt = yield* fs
              .exists(webIndexPath)
              .pipe(Effect.catch(() => Effect.succeed(false)));
            if (!webBuilt) {
              yield* processes.runCommand("pnpm", ["build"], { cwd: root });
            }

            if (
              process.env.NATIVE_BRIDGE_SECRET &&
              /[\r\n]/.test(process.env.NATIVE_BRIDGE_SECRET)
            ) {
              return yield* new LocalRuntimeError({
                code: "INVALID_SECRET",
                message: "Invalid bridge secret format",
              });
            }

            const apiPort = context.ports.api;
            const webPort = context.ports.web;
            const apiUrl = `http://127.0.0.1:${apiPort}`;
            const webUrl = `http://localhost:${webPort}`;
            const devtoolsMcpPort =
              context.ports.devtoolsMcp ??
              (yield* availablePort(DEFAULT_DEVTOOLS_MCP_PORT));
            const devtoolsMcpUrl = devtoolsMcpUrlForPort(devtoolsMcpPort);

            const serverEnv: Record<string, string> = {
              PORT: String(apiPort),
              HOST: "127.0.0.1",
              API_PORT: String(apiPort),
              API_URL: apiUrl,
              APP_URL: webUrl,
              ASSETS_DIR: path.join(root, "apps/web/dist"),
              WORKTREE_ID: context.id,
              AUTH_SECRET: secrets.authSecret,
              ENVIRONMENT: "local",
              DEFAULT_SHARD: "shard-0",
              DATABASE_URL: postgresUrls.CONTROL_DB,
              POSTGRES_CONTROL_DB_URL: postgresUrls.CONTROL_DB,
              POSTGRES_SHARD_0_URL: postgresUrls.SHARD_0,
              POSTGRES_SHARD_1_URL: postgresUrls.SHARD_1,
              CONTROL_DATABASE_URL: postgresUrls.CONTROL_DB,
              SHARD_0_DATABASE_URL: postgresUrls.SHARD_0,
              SHARD_1_DATABASE_URL: postgresUrls.SHARD_1,
              TEMPORAL_ENABLED: String(execution.temporal === true),
              LOCAL_EXTERNAL_EFFECTS:
                process.env.LOCAL_EXTERNAL_EFFECTS ?? "false",
              ENABLED_MODULES: process.env.LOCAL_MODULES ?? "",
              SYSTEM_ADMIN_EMAILS: process.env.LOCAL_SYSTEM_ADMIN_EMAILS ?? "",
              ...(execution.temporal === true
                ? {
                    NATIVE_DISPATCHER_URL: `http://127.0.0.1:${context.ports.dispatcher}`,
                  }
                : {}),
              ...(process.env.NATIVE_BRIDGE_SECRET
                ? { NATIVE_BRIDGE_SECRET: process.env.NATIVE_BRIDGE_SECRET }
                : {}),
            };

            const webEnv: Record<string, string> = {
              API_PORT: String(apiPort),
              API_URL: apiUrl,
              APP_URL: webUrl,
              EFFECT_UI_DEVTOOLS_PORT: String(devtoolsMcpPort),
            };

            const supervised: SupervisedProcess[] = [];
            const activeServices: string[] = [];

            const apiProc = yield* processes.spawnSupervised(
              "api",
              "pnpm",
              ["exec", "tsx", "apps/api/src/index.ts"],
              { cwd: root, env: serverEnv },
            );
            supervised.push(apiProc);
            activeServices.push("api");

            const workerEntryPath = path.join(root, "apps/worker/src/index.ts");
            const workerExists = yield* fs
              .exists(workerEntryPath)
              .pipe(Effect.catch(() => Effect.succeed(false)));
            if (options.withWorker !== false && workerExists) {
              const workerProc = yield* processes.spawnSupervised(
                "worker",
                "pnpm",
                ["exec", "tsx", "apps/worker/src/index.ts"],
                { cwd: root, env: serverEnv },
              );
              supervised.push(workerProc);
              activeServices.push("worker");
            }

            const webProc = yield* processes.spawnSupervised(
              "web",
              "pnpm",
              [
                "--filter",
                "@tx-agent-kit/web",
                "exec",
                "vite",
                "--host",
                "127.0.0.1",
                "--port",
                String(webPort),
                "--strictPort",
              ],
              { cwd: root, env: webEnv },
            );
            supervised.push(webProc);

            const startupContenders: Array<
              Effect.Effect<void, ReadinessTimeoutError | ProcessFailedError>
            > = [
              infra.waitForLocalEndpoint(apiUrl, context.id, 45_000),
              ...supervised.map((proc) =>
                proc.waitExit.pipe(
                  Effect.flatMap((code) =>
                    Effect.fail(
                      new ProcessFailedError({
                        program: proc.label,
                        exitCode: code,
                        message: `${proc.label} exited before development runtime became ready (exit code ${code})`,
                      }),
                    ),
                  ),
                ),
              ),
            ];
            yield* Effect.raceAllFirst(startupContenders);

            const manifest: DevelopmentRuntime = {
              version: 1,
              root,
              pid: process.pid,
              worktreeId: context.id,
              api: apiUrl,
              web: webUrl,
              apiUrl,
              webUrl,
              startedAt: new Date().toISOString(),
              devtoolsMcpPort,
              devtoolsMcpUrl,
              dbSchema: context.schema,
              postgresUrls: redactDatabaseUrls({
                CONTROL_DB: postgresUrls.CONTROL_DB,
                SHARD_0: postgresUrls.SHARD_0,
                SHARD_1: postgresUrls.SHARD_1,
              }),
              workers: activeServices,
            };

            yield* Effect.acquireRelease(
              state.writeActiveRuntime(root, manifest),
              () => state.removeActiveRuntime(root).pipe(Effect.ignore),
            );

            yield* Effect.sync(() => {
              process.stdout.write(
                `Web: ${webUrl} | API: ${apiUrl} | MCP: ${webUrl}/mcp | DevTools MCP: ${devtoolsMcpUrl} | Schema: ${context.schema} | CLI attaches to this worktree.\n`,
              );
            });

            // Wait until any supervised child exits (or SIGINT/SIGTERM interrupts this scope).
            const firstExit = yield* Effect.raceAll(
              supervised.map((proc) =>
                proc.waitExit.pipe(
                  Effect.map((code) => ({ label: proc.label, code })),
                ),
              ),
            );

            if (firstExit.code !== 0) {
              return yield* new ProcessFailedError({
                program: firstExit.label,
                exitCode: firstExit.code,
                message: `${firstExit.label} stopped with exit code ${firstExit.code}`,
              });
            }
          }),
        );

      return { startDevRuntime };
    }),
  );
}
