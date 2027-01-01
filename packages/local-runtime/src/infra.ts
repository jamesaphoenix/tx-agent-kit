import { randomBytes } from "node:crypto";
import {
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schedule,
  Schema,
} from "effect";
import { assertLocalEndpoint, errorText } from "@tx-agent-kit/runtime";
import {
  ReadinessTimeoutError,
  isPlatformNotFound,
  type LocalRuntimeFailure,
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

const collectUsedPorts = (contexts: readonly WorktreeContext[]) =>
  new Set(contexts.flatMap(({ ports }) => Object.values(ports)));

const allocatePort = (used: Set<number>, preferred: number) =>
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

const createWorktreeContext = (
  identity: RepositoryIdentity,
  used: Set<number>,
) =>
  Effect.gen(function* () {
    const id = randomBytes(12).toString("hex");
    return {
      version: 1 as const,
      id,
      project: identity.project,
      root: identity.root,
      primary: identity.primary,
      schema: `wt_${id}`,
      token: randomBytes(32).toString("hex"),
      ports: {
        api: yield* allocatePort(used, DEFAULT_API_PORT),
        web: yield* allocatePort(used, DEFAULT_WEB_PORT),
        devtoolsMcp: yield* allocatePort(used, DEFAULT_DEVTOOLS_MCP_PORT),
      },
    };
  });

export interface LocalInfraService {
  readonly withSharedLock: <A, E, R>(
    root: string,
    name: string,
    action: (identity: RepositoryIdentity) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | LocalRuntimeFailure, R>;
  readonly registeredContexts: (
    root: string,
  ) => Effect.Effect<readonly WorktreeContext[], LocalRuntimeFailure>;
  readonly ensureWorktreeContext: (
    root: string,
  ) => Effect.Effect<WorktreeContext, LocalRuntimeFailure>;
  /** Waits until this worktree's API answers at the address. */
  readonly waitForLocalEndpoint: (
    url: string,
    worktreeId: string,
    patience?: Duration.Input,
  ) => Effect.Effect<void, ReadinessTimeoutError>;
  /** Registers this worktree and brings its database up to date. */
  readonly ensureLocalInfra: (
    root: string,
  ) => Effect.Effect<void, LocalRuntimeFailure>;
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

      const withSharedLock = <A, E, R>(
        root: string,
        name: string,
        action: (identity: RepositoryIdentity) => Effect.Effect<A, E, R>,
      ) =>
        Effect.scoped(
          Effect.gen(function* () {
            const identity = yield* state.repositoryIdentity(root);
            yield* makePrivateDirectory(fs, identity.shared);
            yield* withFileLock(path.join(identity.shared, `${name}.guard`), {
              staleMs: 30_000,
            });
            return yield* action(identity);
          }),
        );

      const registeredContexts = (root: string) =>
        Effect.gen(function* () {
          const identity = yield* state.repositoryIdentity(root);
          const dir = path.join(identity.shared, "worktrees");
          const entries = yield* fs
            .readDirectory(dir)
            .pipe(Effect.catchIf(isPlatformNotFound, () => Effect.succeed([])));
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
            const actual = yield* state.readWorktreeContext(entry.value.root).pipe(
              // Its folder is gone, or is not this worktree any more.
              Effect.catchIf(
                (error) => error._tag !== "PlatformError" || isPlatformNotFound(error),
                () => Effect.succeed(Option.none<WorktreeContext>()),
              ),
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

      const registerWorktree = (
        identity: RepositoryIdentity,
        context: WorktreeContext,
      ) =>
        atomicWriteJson(
          fs,
          {
            directory: path.join(identity.shared, "worktrees"),
            name: `${context.id}.json`,
          },
          WorktreeContextSchema,
          context,
        );

      const ensureLockedWorktreeContext = (
        root: string,
        identity: RepositoryIdentity,
      ) =>
        Effect.gen(function* () {
          yield* state.assertWorktreeAvailable(root);
          const existing = yield* state.readWorktreeContext(root);
          if (Option.isSome(existing)) {
            yield* registerWorktree(identity, existing.value);
            return existing.value;
          }

          const used = collectUsedPorts(yield* registeredContexts(root));
          const value = yield* createWorktreeContext(identity, used);
          yield* state.writeWorktreeContext(identity.root, value);
          yield* registerWorktree(identity, value);
          return value;
        });

      const ensureWorktreeContext = (root: string) =>
        Effect.gen(function* () {
          yield* state.assertWorktreeAvailable(root);
          return yield* withSharedLock(root, "registry", (identity) =>
            ensureLockedWorktreeContext(root, identity),
          );
        });

      const waitForLocalEndpoint = (
        url: string,
        worktreeId: string,
        patience: Duration.Input = "45 seconds",
      ) =>
        Effect.tryPromise(() => assertLocalEndpoint(url, worktreeId)).pipe(
          Effect.retry(
            Schedule.spaced("200 millis").pipe(Schedule.upTo({ duration: patience })),
          ),
          Effect.mapError(
            (error) =>
              new ReadinessTimeoutError({
                label: "local-endpoint",
                url,
                message: `The API at ${url} did not become ready. ${errorText(error)}`,
              }),
          ),
        );

      const ensureLocalInfra = (root: string) =>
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
