import { Console, Context, Effect, FileSystem, Layer, Option, Path } from "effect";
import { ProjectChoices } from "./choices.ts";
import { LocalDatabase } from "./database.ts";
import {
  LocalRuntimeError,
  ProcessFailedError,
  type LocalRuntimeFailure,
} from "./errors.ts";
import { LocalInfra } from "./infra.ts";
import { ProcessSupervisor } from "./process.ts";
import { LocalSeed, localStateDir } from "./seed.ts";
import { WorktreeState, worktreeSettings, worktreeUrls } from "./state.ts";

export interface StartDevRuntimeOptions {
  readonly root?: string | undefined;
}

export interface DevRuntimeService {
  readonly startDevRuntime: (
    options?: StartDevRuntimeOptions,
  ) => Effect.Effect<void, LocalRuntimeFailure>;
}

const labelledExit = <E>({
  label,
  waitExit,
}: {
  readonly label: string;
  readonly waitExit: Effect.Effect<number, E>;
}) => waitExit.pipe(Effect.map((code) => ({ label, code })));

const failOnEarlyExit = ({
  label,
  code,
}: {
  readonly label: string;
  readonly code: number;
}) =>
  Effect.fail(
    new ProcessFailedError({
      program: label,
      exitCode: code,
      message: `${label} exited before development runtime became ready (exit code ${code})`,
    }),
  );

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

      const failWhenRunning = (root: string) =>
        Effect.gen(function* () {
          if (Option.isSome(yield* state.readActiveRuntime(root)))
            return yield* new LocalRuntimeError({
              code: "ALREADY_RUNNING",
              message: "This worktree already has an active development runtime.",
            });
        });

      const startDevRuntime = (options: StartDevRuntimeOptions = {}) =>
        Effect.scoped(
          Effect.gen(function* () {
            const root = options.root ?? (yield* state.repositoryRoot());
            // First, because a paused one loses its lock as soon as somebody else asks for it.
            yield* failWhenRunning(root);
            const context = yield* infra.ensureWorktreeContext(root);
            const { temporal } = yield* choices.read(root);

            // Held for as long as this runs. The CLI and the seeding below use the `state` lock.
            // The lock of one that was killed counts for another ten seconds.
            yield* processes
              .acquireDirectoryLock(path.join(root, "state/dev"), { timeoutMs: 15_000 })
              .pipe(Effect.tapError(() => failWhenRunning(root)));
            yield* state.removeActiveRuntime(root);

            const authSecret = yield* seed.ensureAuthSecret(root);

            yield* processes.runCommand(
              "pnpm",
              ["--silent", "cli", "dev", "seed", "--all"],
              { cwd: root, stderrOnly: true },
            );

            // Seeding (re)starts Postgres, which can change its port, so read the URLs afterwards.
            const databases = yield* database.databaseUrls(root);

            if (!(yield* fs.exists(path.join(root, "apps/web/dist/index.html"))))
              yield* processes.runCommand("pnpm", ["build"], { cwd: root });

            const { ports } = context;
            const { apiUrl, webUrl, devtoolsMcpUrl } = worktreeUrls(ports);

            const serverEnv = {
              ...worktreeSettings(context, authSecret),
              HOST: "127.0.0.1",
              PORT: String(ports.api),
              ASSETS_DIR: path.join(root, "apps/web/dist"),
              POSTGRES_CONTROL_DB_URL: databases.CONTROL_DB,
              POSTGRES_SHARD_0_URL: databases.SHARD_0,
              POSTGRES_SHARD_1_URL: databases.SHARD_1,
              TEMPORAL_ENABLED: String(temporal === true),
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
            const exits = supervised.map(labelledExit);

            yield* Effect.raceAllFirst([
              infra.waitForLocalEndpoint(apiUrl, context.id),
              ...exits.map(Effect.flatMap(failOnEarlyExit)),
            ]);

            yield* Effect.acquireRelease(
              state.writeActiveRuntime(root, {
                root,
                pid: process.pid,
                startedAt: new Date().toISOString(),
                services: supervised.map(({ label }) => label),
              }),
              () =>
                Effect.ignore(state.removeActiveRuntime(root), {
                  log: "Warn",
                  message: "state/runtime.json was not removed",
                }),
            );

            yield* Console.log(
              [
                `Web:          ${webUrl}`,
                `API:          ${apiUrl}`,
                `MCP:          ${webUrl}/mcp`,
                `DevTools MCP: ${devtoolsMcpUrl}`,
                `Sign in with the email and password in ${path.join(path.relative(root, localStateDir(root)), "owner-context.json")}`,
              ].join("\n"),
            );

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
