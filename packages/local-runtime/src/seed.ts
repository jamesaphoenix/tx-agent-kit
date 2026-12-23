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

export interface ResetLocalOutcome {
  readonly reset: true;
  readonly root: string;
}


/** The saved login of a local persona, with the organization and workspace it last used. */
export const LocalPersonaContextSchema = Schema.Struct({
  email: Schema.String,
  password: Schema.String,
  tenantId: Schema.optionalKey(Schema.String),
  workspaceId: Schema.optionalKey(Schema.String),
});
export type LocalPersonaContext = typeof LocalPersonaContextSchema.Type;

/** The local auth secret and the persona logins of a checkout. */
export const localStateDir = (root: string): string => `${root}/state/postgres`;


export interface LocalSeedService {
  /** The secret that signs this checkout's sessions. The first call makes it. */
  readonly ensureAuthSecret: (root: string) => Effect.Effect<string, LocalRuntimeFailure>;
  readonly readPersonaContext: (
    root: string,
    persona: LocalPersona,
  ) => Effect.Effect<Option.Option<LocalPersonaContext>, LocalRuntimeFailure>;
  readonly writePersonaContext: (
    root: string,
    persona: LocalPersona,
    context: LocalPersonaContext,
  ) => Effect.Effect<void, LocalRuntimeFailure>;
  readonly resetLocalState: (
    root: string,
    confirmed: boolean,
  ) => Effect.Effect<ResetLocalOutcome, LocalRuntimeFailure>;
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

      const ensureAuthSecret = (root: string) =>
        Effect.gen(function* () {
          const file = path.join(localStateDir(root), "dev.env");
          yield* makePrivateDirectory(fs, localStateDir(root));
          yield* fs
            .writeFileString(file, `AUTH_SECRET=${randomBytes(32).toString("hex")}\n`, {
              mode: 0o600,
              flag: "wx",
            })
            .pipe(Effect.catchIf(isPlatformAlreadyExists, () => Effect.void));
          const vars = yield* fs.readFileString(file);
          const secret = /^AUTH_SECRET=(.+)$/m.exec(vars)?.[1]?.trim();
          if (!secret)
            return yield* new LocalRuntimeError({
              code: "MISSING_AUTH_SECRET",
              message: `Local AUTH_SECRET is missing in ${file}.`,
            });
          return secret;
        });

      const readPersonaContext = (root: string, persona: LocalPersona) =>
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
        persona: LocalPersona,
        context: LocalPersonaContext,
      ) =>
        atomicWriteJson(
          fs,
          localStateDir(root),
          `${persona}-context.json`,
          LocalPersonaContextSchema,
          context,
        );

      const assertRuntimeStopped = (root: string) =>
        Effect.gen(function* () {
          if (Option.isSome(yield* state.readActiveRuntime(root)))
            return yield* new LocalRuntimeError({
              code: "RUNTIME_ACTIVE",
              message:
                "Stop this worktree's active development runtime before resetting local data.",
            });
        });

      const resetLocalState = (root: string, confirmed: boolean) =>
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
              yield* processes.acquireDirectoryLock(path.join(root, "state/dev"), {
                timeoutMs: 15_000,
              });
              yield* processes.acquireDirectoryLock(path.join(root, "state"), {
                timeoutMs: 15_000,
              });
              yield* assertRuntimeStopped(root);

              yield* database.resetWorktreeDatabase(root);

              for (const persona of LOCAL_PERSONAS)
                yield* fs.remove(
                  path.join(localStateDir(root), `${persona}-context.json`),
                  { force: true },
                );
            }),
          );
          return { reset: true as const, root };
        });

      return {
        ensureAuthSecret,
        readPersonaContext,
        writePersonaContext,
        resetLocalState,
      };
    }),
  );
}
