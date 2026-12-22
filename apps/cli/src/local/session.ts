import type {
  OperationById,
  OperationId,
  RequestFields,
} from "@tx-agent-kit/application";
import {
  WorktreeState,
  type LocalPersona,
  type LocalPersonaContext,
} from "@tx-agent-kit/local-runtime";
import type { AppEnv, DomainError } from "@tx-agent-kit/runtime";
import { Effect, Option } from "effect";
import type { RemoteTransportError } from "../errors";
import { attachToApi } from "./attach";
import { openLocalApplication } from "./open";
import { signInPersona } from "./personas";

/** A persona signed in to this worktree. */
export interface LocalSession {
  readonly execute: <Id extends OperationId>(
    id: Id,
    input: RequestFields,
  ) => Effect.Effect<
    OperationById[Id]["output"]["Type"],
    DomainError | RemoteTransportError
  >;
  readonly login: Required<LocalPersonaContext>;
  /** Only when the application runs in this process. */
  readonly env: AppEnv | undefined;
}

const openSession = (root: string, persona: LocalPersona) =>
  Effect.gen(function* () {
    const { app, env } = yield* openLocalApplication(root);
    const { actor, login } = yield* signInPersona(app, root, persona);
    const execute = <Id extends OperationId>(id: Id, input: RequestFields) =>
      app.execute(id, input, actor);
    return { execute, login, env };
  });

/** Works through the API of a running `pnpm dev`, and otherwise directly on the database. */
export const withLocal = <A, E>(
  root: string,
  persona: LocalPersona,
  action: (session: LocalSession) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const state = yield* WorktreeState;
    const running = yield* state.readActiveRuntime(root);
    const session: LocalSession = yield* Option.isSome(running)
      ? attachToApi(root, persona)
      : openSession(root, persona);
    return yield* action(session);
  }).pipe(Effect.scoped);
