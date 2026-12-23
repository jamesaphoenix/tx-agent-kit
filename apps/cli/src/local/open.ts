import { createApplication } from "@tx-agent-kit/application";
import {
  LocalDatabase,
  LocalInfra,
  LocalSeed,
  ProcessSupervisor,
  worktreeSettings,
} from "@tx-agent-kit/local-runtime";
import { closeTelemetry, openNodeAppEnv } from "@tx-agent-kit/runtime";
import { Effect, Path, type Duration } from "effect";

/** Stops waiting after this long: a command that has its answer must not hang while closing. */
export const closeWithin =
  (limit: Duration.Input) =>
  ({ dispose }: { readonly dispose: () => Promise<void> }) =>
    Effect.tryPromise(() => dispose()).pipe(
      Effect.interruptible,
      Effect.timeout(limit),
      Effect.ignore({ log: "Warn", message: "Something that this command opened did not close" }),
    );

/** The application on this worktree's own databases, in this process, until the scope closes. */
export const openLocalApplication = (root: string) =>
  Effect.gen(function* () {
    const infra = yield* LocalInfra;
    const database = yield* LocalDatabase;
    const seed = yield* LocalSeed;
    const processes = yield* ProcessSupervisor;
    const path = yield* Path.Path;

    // `dev reset` and removing the worktree take the same lock before they empty the database.
    yield* processes.acquireDirectoryLock(path.join(root, "state"));
    const context = yield* infra.ensureWorktreeContext(root);
    const authSecret = yield* seed.ensureAuthSecret(root);
    yield* processes.runCommand("pnpm", ["db:migrate:local"], {
      cwd: root,
      stderrOnly: true,
    });
    // Runs after the databases have closed.
    yield* Effect.addFinalizer(() => closeWithin("10 seconds")({ dispose: closeTelemetry }));
    // Migrating can start Postgres on another port, so the addresses are read afterwards.
    const urls = yield* database.databaseUrls(root);
    const { env } = yield* Effect.acquireRelease(
      Effect.sync(() =>
        openNodeAppEnv({ urls, overrides: worktreeSettings(context, authSecret) }),
      ),
      closeWithin("10 seconds"),
    );
    return { app: createApplication(env), env };
  });
