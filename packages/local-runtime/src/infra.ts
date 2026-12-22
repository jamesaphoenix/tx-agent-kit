import { randomBytes } from "node:crypto";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schedule,
  Schema,
} from "effect";
import { assertLocalEndpoint } from "@tx-agent-kit/runtime";
import {
  LocalRuntimeError,
  LockError,
  ProcessFailedError,
  ReadinessTimeoutError,
  WorktreeOwnershipError,
  isPlatformNotFound,
} from "./errors.ts";
import {
  atomicWriteJson,
  decodeJsonText,
  makePrivateDirectory,
  readFileIfExists,
} from "./files.ts";
import {
  DEFAULT_API_PORT,
  DEFAULT_DEVTOOLS_MCP_PORT,
  DEFAULT_WEB_PORT,
  WorktreeContextSchema,
  WorktreeState,
  availablePort,
  type RepositoryIdentity,
  type WorktreeContext,
} from "./state.ts";
import { ProcessSupervisor, withFileLock } from "./process.ts";

const decodeRegisteredContext = Schema.decodeUnknownOption(WorktreeContextSchema);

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
  /** Waits until this worktree's API answers at the address. */
  readonly waitForLocalEndpoint: (
    url: string,
    worktreeId: string,
  ) => Effect.Effect<void, ReadinessTimeoutError>;
  /** Registers this worktree and brings its database up to date. */
  readonly ensureLocalInfra: (
    root: string,
  ) => Effect.Effect<
    void,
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
            yield* makePrivateDirectory(fs, identity.shared);
            const guard = path.join(identity.shared, `${name}.guard`);
            yield* touchGuardFile(guard);
            yield* withFileLock(guard, { staleMs: 30_000 });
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
            // An entry disappears when its worktree is removed.
            const text = yield* readFileIfExists(fs, path.join(dir, file));
            if (Option.isNone(text)) continue;
            // Unreadable JSON fails, because it may hide a worktree in use. JSON of another shape
            // owns nothing.
            const json = yield* decodeJsonText(
              Schema.Json,
              text.value,
              `state/shared/worktrees/${file}`,
            );
            const entry = decodeRegisteredContext(json);
            if (Option.isNone(entry)) continue;
            // The worktree's own file decides, so a copied or edited entry never grants access.
            const actual = yield* state
              .readWorktreeContext(entry.value.root)
              .pipe(
                Effect.catch(() => Effect.succeed(Option.none<WorktreeContext>())),
              );
            if (
              Option.isSome(actual) &&
              actual.value.id === entry.value.id &&
              actual.value.token === entry.value.token
            )
              verified.push(actual.value);
          }
          return verified;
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
              const register = (context: WorktreeContext) =>
                atomicWriteJson(
                  fs,
                  path.join(identity.shared, "worktrees"),
                  `${context.id}.json`,
                  WorktreeContextSchema,
                  context,
                );
              const existing = yield* state.readWorktreeContext(root);
              if (Option.isSome(existing)) {
                yield* register(existing.value);
                return existing.value;
              }

              const used = new Set(
                (yield* registeredContexts(root)).flatMap(({ ports }) =>
                  Object.values(ports),
                ),
              );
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
              const id = randomBytes(12).toString("hex");
              const value: WorktreeContext = {
                version: 1,
                id,
                project: identity.project,
                root: identity.root,
                primary: identity.primary,
                schema: `wt_${id}`,
                token: randomBytes(32).toString("hex"),
                ports: {
                  api: yield* allocate(DEFAULT_API_PORT),
                  web: yield* allocate(DEFAULT_WEB_PORT),
                  devtoolsMcp: yield* allocate(DEFAULT_DEVTOOLS_MCP_PORT),
                },
              };
              yield* state.writeWorktreeContext(identity.root, value);
              yield* register(value);
              return value;
            }),
          );
        });

      const waitForLocalEndpoint = (url: string, worktreeId: string) =>
        Effect.tryPromise(() => assertLocalEndpoint(url, worktreeId)).pipe(
          Effect.retry(Schedule.spaced("200 millis")),
          Effect.timeout("45 seconds"),
          Effect.mapError(
            () =>
              new ReadinessTimeoutError({
                label: "local-endpoint",
                url,
                message: `Development API at ${url} did not become ready within 45 seconds.`,
              }),
          ),
        );

      const ensureLocalInfra = (
        root: string,
      ): Effect.Effect<
        void,
        WorktreeOwnershipError | LockError | LocalRuntimeError | ProcessFailedError
      > =>
        Effect.gen(function* () {
          yield* ensureWorktreeContext(root);
          // Migrating also creates this worktree's part of the database.
          yield* processes.runCommand("pnpm", ["db:migrate:local"], {
            cwd: root,
            stderrOnly: true,
          });
        });

      return {
        withSharedLock,
        registeredContexts,
        ensureWorktreeContext,
        waitForLocalEndpoint,
        ensureLocalInfra,
      };
    }),
  );
}
