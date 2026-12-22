import { Context, Effect, FileSystem, Layer, Option, Path } from "effect";
import { ProjectChoices } from "./choices.ts";
import { LocalDatabase } from "./database.ts";
import {
  LocalRuntimeError,
  LockError,
  ProcessFailedError,
  ReadinessTimeoutError,
  WorktreeOwnershipError,
} from "./errors.ts";
import { LocalInfra } from "./infra.ts";
import { ProcessSupervisor } from "./process.ts";
import { LocalSeed } from "./seed.ts";
import { WorktreeState, worktreeSettings, worktreeUrls } from "./state.ts";

export interface StartDevRuntimeOptions {
  readonly root?: string | undefined;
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
      const choices = yield* ProjectChoices;
      const processes = yield* ProcessSupervisor;
      const infra = yield* LocalInfra;
      const database = yield* LocalDatabase;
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
            const { temporal } = yield* choices.read(root);

            // Held for as long as this runs. The CLI and the seeding below use the `state` lock.
            yield* processes
              .acquireDirectoryLock(path.join(root, "state/dev"), { timeoutMs: 1_000 })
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

            yield* processes.runCommand(
              "pnpm",
              ["--silent", "cli", "dev", "seed", "--all"],
              { cwd: root, stderrOnly: true },
            );

            // Seeding (re)starts Postgres, which can change its port, so read the URLs afterwards.
            const databases = yield* database.databaseUrls(root);

            const webIndexPath = path.join(root, "apps/web/dist/index.html");
            const webBuilt = yield* fs
              .exists(webIndexPath)
              .pipe(Effect.catch(() => Effect.succeed(false)));
            if (!webBuilt) {
              yield* processes.runCommand("pnpm", ["build"], { cwd: root });
            }

            const { ports } = context;
            const { apiUrl, webUrl, devtoolsMcpUrl } = worktreeUrls(ports);

            const serverEnv = {
              ...worktreeSettings(context, secrets.authSecret),
              HOST: "127.0.0.1",
              PORT: String(ports.api),
              ASSETS_DIR: path.join(root, "apps/web/dist"),
              POSTGRES_CONTROL_DB_URL: databases.CONTROL_DB,
              POSTGRES_SHARD_0_URL: databases.SHARD_0,
              POSTGRES_SHARD_1_URL: databases.SHARD_1,
              TEMPORAL_ENABLED: String(temporal === true),
              LOCAL_EXTERNAL_EFFECTS:
                process.env.LOCAL_EXTERNAL_EFFECTS ?? "false",
            };
            const webEnv = {
              API_URL: apiUrl,
              EFFECT_UI_DEVTOOLS_PORT: String(ports.devtoolsMcp),
            };

            const start = (
              label: string,
              args: readonly string[],
              env: Readonly<Record<string, string>>,
            ) => processes.spawnSupervised(label, "pnpm", args, { cwd: root, env });
            const supervised = [
              yield* start("api", ["exec", "tsx", "apps/api/src/index.ts"], serverEnv),
              yield* start(
                "worker",
                ["exec", "tsx", "apps/worker/src/index.ts"],
                serverEnv,
              ),
              yield* start(
                "web",
                [
                  "--filter",
                  "@tx-agent-kit/web",
                  "exec",
                  "vite",
                  "--host",
                  "127.0.0.1",
                  "--port",
                  String(ports.web),
                  "--strictPort",
                ],
                webEnv,
              ),
            ];
            const exits = supervised.map(({ label, waitExit }) =>
              waitExit.pipe(Effect.map((code) => ({ label, code }))),
            );

            yield* Effect.raceAllFirst([
              infra.waitForLocalEndpoint(apiUrl, context.id),
              ...exits.map(
                Effect.flatMap(({ label, code }) =>
                  Effect.fail(
                    new ProcessFailedError({
                      program: label,
                      exitCode: code,
                      message: `${label} exited before development runtime became ready (exit code ${code})`,
                    }),
                  ),
                ),
              ),
            ]);

            yield* Effect.acquireRelease(
              state.writeActiveRuntime(root, {
                root,
                pid: process.pid,
                startedAt: new Date().toISOString(),
                services: supervised.map(({ label }) => label),
              }),
              () => state.removeActiveRuntime(root).pipe(Effect.ignore),
            );

            yield* Effect.sync(() => {
              process.stdout.write(
                `Web: ${webUrl} | API: ${apiUrl} | MCP: ${webUrl}/mcp | DevTools MCP: ${devtoolsMcpUrl} | Schema: ${context.schema} | CLI attaches to this worktree.\n`,
              );
            });

            // Wait until any supervised child exits (or SIGINT/SIGTERM interrupts this scope).
            const firstExit = yield* Effect.raceAll(exits);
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
