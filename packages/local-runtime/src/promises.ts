import { Effect, ManagedRuntime, Option } from "effect";
import { LocalDatabase, type LocalDatabaseService } from "./database.ts";
import { LocalInfra, type LocalInfraService } from "./infra.ts";
import { LocalRuntimeLive } from "./layer.ts";
import type { RepositoryIdentity } from "./state.ts";

// Promise versions of the services, for scripts. state.ts has the ones that must load without this
// package's index.

const runtime = ManagedRuntime.make(LocalRuntimeLive);
const runInfra = <A, E>(
  use: (infra: LocalInfraService) => Effect.Effect<A, E>,
): Promise<A> => runtime.runPromise(LocalInfra.use(use));
const runDatabase = <A, E>(
  use: (database: LocalDatabaseService) => Effect.Effect<A, E>,
): Promise<A> => runtime.runPromise(LocalDatabase.use(use));

/** Rejects with the action's own error when it fails. */
export const withSharedLock = <A>(
  root: string,
  name: string,
  action: (identity: RepositoryIdentity) => Promise<A>,
) =>
  runInfra((infra) =>
    infra.withSharedLock(root, name, (identity) =>
      Effect.promise(() => action(identity)),
    ),
  );

export const registeredContexts = (root: string) =>
  runInfra((infra) => infra.registeredContexts(root));

export const ensureWorktreeContext = (root: string) =>
  runInfra((infra) => infra.ensureWorktreeContext(root));

export const readWorktreeDatabase = (root: string) =>
  runDatabase((database) =>
    database.readWorktreeDatabase(root).pipe(Effect.map(Option.getOrUndefined)),
  );

export const ensureWorktreeDatabase = (root: string) =>
  runDatabase((database) => database.ensureWorktreeDatabase(root));

export const removeWorktreeDatabase = (root: string) =>
  runDatabase((database) => database.removeWorktreeDatabase(root));

export const stopSharedDatabase = (root: string) =>
  runDatabase((database) => database.stopSharedDatabase(root));
