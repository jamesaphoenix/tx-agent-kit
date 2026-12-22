import { randomBytes } from "node:crypto";
import {
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
} from "effect";
import type { Scope } from "effect/Scope";
import { assertLocalEndpoint, type DatabaseUrls } from "@tx-agent-kit/runtime";
import {
  LocalRuntimeError,
  LockError,
  ProcessFailedError,
  ReadinessTimeoutError,
  WorktreeOwnershipError,
  causeMessage,
  isPlatformNotFound,
} from "./errors.ts";
import {
  DEFAULT_API_PORT,
  DEFAULT_DEVTOOLS_MCP_PORT,
  DEFAULT_DISPATCHER_PORT,
  DEFAULT_WEB_PORT,
  POSTGRES_BINDINGS,
  WorktreeState,
  availablePort,
  type RepositoryIdentity,
  type WorktreeContext,
  type WorktreePostgres,
} from "./state.ts";
import { ProcessSupervisor, withFileLock } from "./process.ts";

export const postgresConnectionVariable = (binding: string): string =>
  `POSTGRES_${binding}_URL`;

export interface LocalInfraService {
  readonly withSharedLock: <A, E, R>(
    root: string,
    name: string,
    action: (identity: RepositoryIdentity) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | LockError | LocalRuntimeError, R>;
  readonly registeredContexts: (
    root: string,
  ) => Effect.Effect<readonly WorktreeContext[], LocalRuntimeError>;
  readonly ensureWorktreeContext: (
    root: string,
  ) => Effect.Effect<
    WorktreeContext,
    WorktreeOwnershipError | LockError | LocalRuntimeError
  >;
  readonly configureLocalPostgresEnv: (
    root: string,
  ) => Effect.Effect<
    DatabaseUrls,
    WorktreeOwnershipError | LocalRuntimeError | ProcessFailedError
  >;
  readonly waitForLocalEndpoint: (
    url: string,
    worktreeId: string,
    timeoutMs?: number,
    path?: string,
  ) => Effect.Effect<void, ReadinessTimeoutError>;
  readonly ensureLocalInfra: (
    root: string,
  ) => Effect.Effect<
    {
      readonly context: WorktreeContext;
      readonly postgresUrls: DatabaseUrls;
    },
    WorktreeOwnershipError | LockError | LocalRuntimeError | ProcessFailedError
  >;
}

export class LocalInfra extends Context.Service<
  LocalInfra,
  LocalInfraService
>()("@tx-agent-kit/local-runtime/infra/LocalInfra") {
  static readonly Live = Layer.effect(
    this,
    Effect.gen(function* () {
      const state = yield* WorktreeState;
      const processes = yield* ProcessSupervisor;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const touchGuardFile = (
        filePath: string,
      ): Effect.Effect<void, LocalRuntimeError> =>
        Effect.scoped(
          fs.open(filePath, { flag: "a", mode: 0o600 }).pipe(
            Effect.asVoid,
            Effect.mapError(
              (error) =>
                new LocalRuntimeError({
                  code: "FS_OPEN_FAILED",
                  message: `Failed to touch lock guard ${filePath}: ${error.message}`,
                }),
            ),
          ),
        );

      const withSharedLock = <A, E, R>(
        root: string,
        name: string,
        action: (identity: RepositoryIdentity) => Effect.Effect<A, E, R>,
      ): Effect.Effect<A, E | LockError | LocalRuntimeError, R> =>
        Effect.scoped(
          Effect.gen(function* () {
            const identity = yield* state.repositoryIdentity(root);
            yield* fs
              .makeDirectory(identity.shared, { recursive: true, mode: 0o700 })
              .pipe(
                Effect.mapError(
                  (error) =>
                    new LocalRuntimeError({
                      code: "FS_MKDIR_FAILED",
                      message: `Failed to create ${identity.shared}: ${error.message}`,
                    }),
                ),
              );
            const guard = path.join(identity.shared, `${name}.guard`);
            yield* touchGuardFile(guard);
            yield* withFileLock(guard, {
              staleMs: 30_000,
              timeoutMs: 60_000,
              retryDelayMs: 150,
            });
            return yield* action(identity);
          }),
        );

      const registeredContexts = (
        root: string,
      ): Effect.Effect<readonly WorktreeContext[], LocalRuntimeError> =>
        Effect.gen(function* () {
          const identity = yield* state.repositoryIdentity(root);
          const dir = path.join(identity.shared, "worktrees");
          const entries = yield* fs.readDirectory(dir).pipe(
            Effect.catch((error) =>
              isPlatformNotFound(error)
                ? Effect.succeed<ReadonlyArray<string>>([])
                : Effect.fail(
                    new LocalRuntimeError({
                      code: "FS_READDIR_FAILED",
                      message: `Failed to read ${dir}: ${error.message}`,
                    }),
                  ),
            ),
          );
          const verified: WorktreeContext[] = [];
          for (const file of entries) {
            if (!/^[a-f0-9]{24}\.json$/.test(file)) continue;
            const raw = yield* fs
              .readFileString(path.join(dir, file), "utf8")
              .pipe(Effect.catch(() => Effect.succeed("")));
            if (!raw) continue;
            const candidate = yield* Schema.decodeEffect(
              Schema.fromJsonString(
                Schema.Struct({
                  id: Schema.String,
                  root: Schema.String,
                  token: Schema.String,
                }),
              ),
            )(raw).pipe(Effect.catch(() => Effect.succeed(undefined)));
            if (!candidate) continue;
            const actualOpt = yield* state
              .readWorktreeContext(candidate.root)
              .pipe(
                Effect.catch(() =>
                  Effect.succeed(Option.none<WorktreeContext>()),
                ),
              );
            const actual = Option.getOrUndefined(actualOpt);
            if (
              actual &&
              actual.id === candidate.id &&
              actual.token === candidate.token
            ) {
              verified.push(actual);
            }
          }
          return verified;
        });

      const writeRegistryEntry = (
        registryDir: string,
        context: WorktreeContext,
      ): Effect.Effect<void, LocalRuntimeError> =>
        Effect.gen(function* () {
          yield* fs
            .makeDirectory(registryDir, { recursive: true, mode: 0o700 })
            .pipe(
              Effect.mapError(
                (error) =>
                  new LocalRuntimeError({
                    code: "FS_MKDIR_FAILED",
                    message: `Failed to create ${registryDir}: ${error.message}`,
                  }),
              ),
            );
          const target = path.join(registryDir, `${context.id}.json`);
          const temp = `${target}.${Buffer.from(randomBytes(6)).toString("hex")}.tmp`;
          yield* fs
            .writeFileString(temp, `${JSON.stringify(context)}\n`, {
              mode: 0o600,
              flag: "wx",
            })
            .pipe(
              Effect.mapError(
                (error) =>
                  new LocalRuntimeError({
                    code: "FS_WRITE_FAILED",
                    message: `Failed to write ${temp}: ${error.message}`,
                  }),
              ),
            );
          yield* fs.rename(temp, target).pipe(
            Effect.tapError(() =>
              fs.remove(temp, { force: true }).pipe(Effect.ignore),
            ),
            Effect.mapError(
              (error) =>
                new LocalRuntimeError({
                  code: "FS_RENAME_FAILED",
                  message: `Failed to register worktree ${target}: ${error.message}`,
                }),
            ),
          );
        });

      const ensureWorktreeContext = (
        root: string,
      ): Effect.Effect<
        WorktreeContext,
        WorktreeOwnershipError | LockError | LocalRuntimeError
      > =>
        Effect.gen(function* () {
          yield* state.assertWorktreeAvailable(root);
          return yield* withSharedLock(root, "registry", (identity) =>
            Effect.gen(function* () {
              yield* state.assertWorktreeAvailable(root);
              const registryDir = path.join(identity.shared, "worktrees");
              const existingOpt = yield* state.readWorktreeContext(root);
              const contexts = yield* registeredContexts(root);
              const used = new Set<number>();
              for (const entry of contexts) {
                used.add(entry.ports.api);
                used.add(entry.ports.web);
                used.add(entry.ports.dispatcher);
                if (entry.ports.devtoolsMcp !== undefined) {
                  used.add(entry.ports.devtoolsMcp);
                }
              }
              const allocate = (preferred: number) =>
                Effect.gen(function* () {
                  let candidate = preferred;
                  while (used.has(candidate)) candidate += 1;
                  let port = yield* availablePort(candidate);
                  while (used.has(port)) {
                    port = yield* availablePort(0);
                  }
                  used.add(port);
                  return port;
                });

              if (Option.isSome(existingOpt)) {
                const existing = existingOpt.value;
                if (existing.ports.devtoolsMcp !== undefined) {
                  yield* writeRegistryEntry(registryDir, existing);
                  return existing;
                }
                used.add(existing.ports.api);
                used.add(existing.ports.web);
                used.add(existing.ports.dispatcher);
                const devtoolsMcp = yield* allocate(DEFAULT_DEVTOOLS_MCP_PORT);
                const upgraded: WorktreeContext = {
                  ...existing,
                  ports: {
                    ...existing.ports,
                    devtoolsMcp,
                  },
                };
                yield* state.writeWorktreeContext(identity.root, upgraded);
                yield* writeRegistryEntry(registryDir, upgraded);
                return upgraded;
              }

              const id = Buffer.from(randomBytes(12)).toString("hex");
              const api = yield* allocate(DEFAULT_API_PORT);
              const web = yield* allocate(DEFAULT_WEB_PORT);
              const dispatcher = yield* allocate(DEFAULT_DISPATCHER_PORT);
              const devtoolsMcp = yield* allocate(DEFAULT_DEVTOOLS_MCP_PORT);
              const value: WorktreeContext = {
                version: 1,
                id,
                project: identity.project,
                root: identity.root,
                primary: identity.primary,
                prefix: `tx-${identity.project}-${id}`,
                schema: `wt_${id}`,
                token: Buffer.from(randomBytes(32)).toString("hex"),
                ports: { api, web, dispatcher, devtoolsMcp },
              };
              yield* state.writeWorktreeContext(identity.root, value);
              yield* writeRegistryEntry(registryDir, value);
              return value;
            }),
          );
        });

      const configureLocalPostgresEnv = (
        root: string,
      ): Effect.Effect<
        DatabaseUrls,
        WorktreeOwnershipError | LocalRuntimeError | ProcessFailedError
      > =>
        Effect.gen(function* () {
          let ownedOpt: Option.Option<WorktreePostgres> =
            yield* state.readWorktreePostgres(root);
          if (Option.isNone(ownedOpt)) {
            yield* processes.runCommand(
              "pnpm",
              ["exec", "tsx", "scripts/infra.ts", "ensure"],
              { cwd: root, stderrOnly: true },
            );
            ownedOpt = yield* state.readWorktreePostgres(root);
          }
          const owned = Option.getOrUndefined(ownedOpt);
          if (!owned) {
            return yield* new LocalRuntimeError({
              code: "POSTGRES_NOT_PROVISIONED",
              message:
                "Run pnpm infra:ensure to create this worktree's local Postgres schemas",
            });
          }
          const controlUrl = owned.urls.CONTROL_DB;
          const shard0Url = owned.urls.SHARD_0;
          const shard1Url = owned.urls.SHARD_1;
          if (!controlUrl || !shard0Url || !shard1Url) {
            return yield* new LocalRuntimeError({
              code: "POSTGRES_URLS_INCOMPLETE",
              message:
                "Worktree Postgres descriptor is missing CONTROL_DB, SHARD_0, or SHARD_1 URLs",
            });
          }
          for (const binding of POSTGRES_BINDINGS) {
            const url = owned.urls[binding];
            if (url) {
              process.env[postgresConnectionVariable(binding)] = url;
            }
          }
          process.env.CONTROL_DATABASE_URL = controlUrl;
          process.env.SHARD_0_DATABASE_URL = shard0Url;
          process.env.SHARD_1_DATABASE_URL = shard1Url;
          return {
            CONTROL_DB: controlUrl,
            SHARD_0: shard0Url,
            SHARD_1: shard1Url,
          };
        });

      const waitForLocalEndpoint = (
        url: string,
        worktreeId: string,
        timeoutMs = 45_000,
        endpointPath = "/api/health",
      ): Effect.Effect<void, ReadinessTimeoutError> =>
        Effect.gen(function* () {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            const check = yield* Effect.tryPromise({
              try: () => assertLocalEndpoint(url, worktreeId, endpointPath),
              catch: (cause) =>
                new ReadinessTimeoutError({
                  label: "local-endpoint",
                  url,
                  message: causeMessage(cause),
                }),
            }).pipe(Effect.result);
            if (check._tag === "Success") return;
            yield* Effect.sleep(Duration.millis(200));
          }
          return yield* new ReadinessTimeoutError({
            label: "local-endpoint",
            url,
            message: `Development API at ${url} did not become ready within ${timeoutMs}ms.`,
          });
        });

      const ensureLocalInfra = (
        root: string,
      ): Effect.Effect<
        {
          readonly context: WorktreeContext;
          readonly postgresUrls: DatabaseUrls;
        },
        WorktreeOwnershipError | LockError | LocalRuntimeError | ProcessFailedError
      > =>
        Effect.gen(function* () {
          const context = yield* ensureWorktreeContext(root);
          yield* processes.runCommand("pnpm", ["db:migrate:local"], {
            cwd: root,
            stderrOnly: true,
          });
          // Migrating (re)starts Postgres, which can change its port, so read the URLs afterwards.
          const postgresUrls = yield* configureLocalPostgresEnv(root);
          return {
            context,
            postgresUrls,
          };
        });

      return {
        withSharedLock,
        registeredContexts,
        ensureWorktreeContext,
        configureLocalPostgresEnv,
        waitForLocalEndpoint,
        ensureLocalInfra,
      };
    }),
  );
}

export type LocalInfraScope = Scope;
