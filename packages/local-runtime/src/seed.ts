import { randomBytes } from "node:crypto";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
} from "effect";
import { LocalDatabase } from "./database.ts";
import {
  LocalRuntimeError,
  isPlatformAlreadyExists,
  type LocalRuntimeFailure,
} from "./errors.ts";
import {
  atomicWriteJson,
  decodeJsonText,
  makePrivateDirectory,
  readFileIfExists,
} from "./files.ts";
import { ProcessSupervisor } from "./process.ts";
import { WorktreeState } from "./state.ts";

export const LOCAL_PERSONAS = ["owner", "admin", "member"] as const;
export type LocalPersona = (typeof LOCAL_PERSONAS)[number];

export interface SeedPersonaOutcome {
  readonly persona: LocalPersona;
  readonly email: string;
  readonly organization: string | null;
  readonly workspace: string | null;
}

export interface ResetLocalOutcome {
  readonly reset: true;
  readonly root: string;
}

export interface LocalSecrets {
  readonly path: string;
  readonly authSecret: string;
}

export const isLocalPersona = (value: string) =>
  value === "owner" || value === "admin" || value === "member";

/** The saved login of a local persona, with the organization and workspace it last used. */
export const LocalPersonaContextSchema = Schema.Struct({
  email: Schema.String,
  password: Schema.String,
  tenantId: Schema.optional(Schema.String),
  workspaceId: Schema.optional(Schema.String),
});
export type LocalPersonaContext = typeof LocalPersonaContextSchema.Type;

/** The local auth secret and the persona logins of a checkout. */
export const localStateDir = (root: string): string => `${root}/state/postgres`;

const parseAuthSecret = (rawText: string): string | undefined => {
  const match = /^AUTH_SECRET=(.+)$/m.exec(rawText);
  const value = match?.[1]?.trim();
  return value && value.length > 0 ? value : undefined;
};

export interface LocalSeedService {
  readonly ensureLocalSecrets: (
    root: string,
  ) => Effect.Effect<LocalSecrets, LocalRuntimeError>;
  readonly readPersonaContext: (
    root: string,
    persona: string,
  ) => Effect.Effect<Option.Option<LocalPersonaContext>, LocalRuntimeError>;
  readonly writePersonaContext: (
    root: string,
    persona: string,
    context: LocalPersonaContext,
  ) => Effect.Effect<void, LocalRuntimeError>;
  readonly resetLocalState: (
    root: string,
    confirmed: boolean,
  ) => Effect.Effect<ResetLocalOutcome, LocalRuntimeFailure>;
  readonly runSeedPersonas: <E, R = never>(
    root: string,
    personas: readonly LocalPersona[],
    seedPersona: (
      persona: LocalPersona,
    ) => Effect.Effect<SeedPersonaOutcome, E, R>,
  ) => Effect.Effect<readonly SeedPersonaOutcome[], E | LocalRuntimeError, R>;
}

export class LocalSeed extends Context.Service<LocalSeed, LocalSeedService>()(
  "@tx-agent-kit/local-runtime/seed/LocalSeed",
) {
  static readonly Live = Layer.effect(
    this,
    Effect.gen(function* () {
      const state = yield* WorktreeState;
      const database = yield* LocalDatabase;
      const processes = yield* ProcessSupervisor;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const ensureLocalSecrets = (
        root: string,
      ): Effect.Effect<LocalSecrets, LocalRuntimeError> =>
        Effect.gen(function* () {
          const stateDir = localStateDir(root);
          yield* makePrivateDirectory(fs, stateDir);
          const envPath = path.join(stateDir, "dev.env");
          const exists = yield* fs.exists(envPath).pipe(
            Effect.mapError(
              (error) =>
                new LocalRuntimeError({
                  code: "FS_ACCESS_FAILED",
                  message: `Failed to check ${envPath}: ${error.message}`,
                }),
            ),
          );
          if (!exists) {
            const generated = randomBytes(32).toString("hex");
            yield* fs
              .writeFileString(envPath, `AUTH_SECRET=${generated}\n`, {
                mode: 0o600,
                flag: "wx",
              })
              .pipe(
                Effect.catch((error) =>
                  isPlatformAlreadyExists(error)
                    ? Effect.void
                    : Effect.fail(
                        new LocalRuntimeError({
                          code: "FS_WRITE_FAILED",
                          message: `Failed to initialize ${envPath}: ${error.message}`,
                        }),
                      ),
                ),
              );
          }
          const raw = yield* fs.readFileString(envPath, "utf8").pipe(
            Effect.mapError(
              (error) =>
                new LocalRuntimeError({
                  code: "FS_READ_FAILED",
                  message: `Failed to read ${envPath}: ${error.message}`,
                }),
            ),
          );
          const authSecret = parseAuthSecret(raw);
          if (!authSecret) {
            return yield* new LocalRuntimeError({
              code: "MISSING_AUTH_SECRET",
              message: `Local AUTH_SECRET is missing in ${envPath}.`,
            });
          }
          return { path: envPath, authSecret };
        });

      const readPersonaContext = (
        root: string,
        persona: string,
      ): Effect.Effect<Option.Option<LocalPersonaContext>, LocalRuntimeError> =>
        Effect.gen(function* () {
          const name = `${persona}-context.json`;
          const raw = yield* readFileIfExists(fs, path.join(localStateDir(root), name));
          if (Option.isNone(raw)) return Option.none<LocalPersonaContext>();
          return Option.some(
            yield* decodeJsonText(LocalPersonaContextSchema, raw.value, name),
          );
        });

      const writePersonaContext = (
        root: string,
        persona: string,
        context: LocalPersonaContext,
      ): Effect.Effect<void, LocalRuntimeError> =>
        atomicWriteJson(
          fs,
          localStateDir(root),
          `${persona}-context.json`,
          LocalPersonaContextSchema,
          context,
        );

      const assertRuntimeStopped = (
        root: string,
      ): Effect.Effect<void, LocalRuntimeError> =>
        Effect.gen(function* () {
          const active = yield* state.readActiveRuntime(root);
          if (Option.isSome(active)) {
            return yield* new LocalRuntimeError({
              code: "RUNTIME_ACTIVE",
              message:
                "Stop this worktree's active development runtime before resetting local data.",
            });
          }
        });

      const resetLocalState = (
        root: string,
        confirmed: boolean,
      ): Effect.Effect<ResetLocalOutcome, LocalRuntimeFailure> =>
        Effect.gen(function* () {
          if (!confirmed) {
            return yield* new LocalRuntimeError({
              code: "CONFIRMATION_REQUIRED",
              message: "Use --yes to reset this worktree's local data.",
            });
          }
          yield* assertRuntimeStopped(root);

          yield* Effect.scoped(
            Effect.gen(function* () {
              // Lock ordering matches DevRuntime: state/dev -> state.
              yield* processes.acquireDirectoryLock(
                path.join(root, "state/dev"),
                {
                  staleMs: 10_000,
                  timeoutMs: 15_000,
                },
              );
              yield* processes.acquireDirectoryLock(path.join(root, "state"), {
                staleMs: 10_000,
                timeoutMs: 15_000,
              });
              yield* assertRuntimeStopped(root);

              yield* database.resetWorktreeDatabase(root);

              for (const persona of LOCAL_PERSONAS) {
                yield* fs
                  .remove(path.join(localStateDir(root), `${persona}-context.json`), {
                    force: true,
                  })
                  .pipe(
                    Effect.mapError(
                      (error) =>
                        new LocalRuntimeError({
                          code: "FS_REMOVE_FAILED",
                          message: `Failed to remove ${persona} context: ${error.message}`,
                        }),
                    ),
                  );
              }
            }),
          );
          return { reset: true as const, root };
        });

      const runSeedPersonas = <E, R = never>(
        root: string,
        personas: readonly LocalPersona[],
        seedPersona: (
          persona: LocalPersona,
        ) => Effect.Effect<SeedPersonaOutcome, E, R>,
      ): Effect.Effect<readonly SeedPersonaOutcome[], E | LocalRuntimeError, R> =>
        Effect.gen(function* () {
          yield* ensureLocalSecrets(root);
          const results: SeedPersonaOutcome[] = [];
          for (const persona of personas) {
            const outcome = yield* seedPersona(persona);
            results.push(outcome);
          }
          return results;
        });

      return {
        ensureLocalSecrets,
        readPersonaContext,
        writePersonaContext,
        resetLocalState,
        runSeedPersonas,
      };
    }),
  );
}
