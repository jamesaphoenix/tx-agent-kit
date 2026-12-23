import type { createApplication, Implementation } from "@tx-agent-kit/application";
import { Principal } from "@tx-agent-kit/application/api";
import { continueTrace, traceCarrier, type DomainError } from "@tx-agent-kit/runtime";
import { failure, toHttpError } from "@tx-agent-kit/runtime/errors";
import { Context, Effect } from "effect";
import { HttpServerRequest } from "effect/http";

type Application = ReturnType<typeof createApplication>;

export const RequestApp = Context.Reference<Application | undefined>(
  "@tx-agent-kit/api/api/run-operation/RequestApp",
  { defaultValue: () => undefined },
);

export const requestApp = Effect.flatMap(RequestApp, (app) =>
  app
    ? Effect.succeed(app)
    : Effect.die(failure("unavailable", "The request came without its application.")),
);

/** Answers what the caller did wrong. What we did wrong gets out, for `handleOperation` to throw. */
export const answerMistakes = <A, R>(program: Effect.Effect<A, DomainError, R>) =>
  Effect.catch(program, (error) =>
    error.code === "unavailable" ? Effect.die(error) : Effect.fail(toHttpError(error)),
  );

/** Uses the application as a part of the request's trace. */
const inRequest = <A>(use: (app: Application) => Effect.Effect<A, DomainError>) =>
  Effect.gen(function* () {
    const app = yield* requestApp;
    const { headers } = yield* HttpServerRequest.HttpServerRequest;
    return yield* answerMistakes(continueTrace(use(app), traceCarrier(new Headers(headers))));
  });

export const runPublic = <Input, Output>(
  operation: Implementation<Input, Output>,
  input: NoInfer<Input>,
) => inRequest((app) => app.invoke(operation, input));

export const runAuthed = <Input, Output>(
  operation: Implementation<Input, Output>,
  input: NoInfer<Input>,
) =>
  Effect.flatMap(Principal, (actor) =>
    inRequest((app) => app.invoke(operation, input, actor, { preAuthenticated: true })),
  );

/** Handler for an operation whose input is entirely in the path. */
export const fromPath =
  <Input, Output>(operation: Implementation<Input, Output>) =>
  (request: { readonly params: Input }) =>
    runAuthed(operation, request.params);
