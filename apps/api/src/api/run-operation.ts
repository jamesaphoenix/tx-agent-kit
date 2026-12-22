import type { createApplication, Operation } from "@tx-agent-kit/application";
import { Principal } from "@tx-agent-kit/application/api";
import { UnavailableError, toHttpError } from "@tx-agent-kit/runtime/errors";
import { Context, Effect } from "effect";

export const RequestApp = Context.Reference<
  ReturnType<typeof createApplication> | undefined
>("@tx-agent-kit/api/api/run-operation/RequestApp", { defaultValue: () => undefined });

const requireRequestApp = Effect.flatMap(RequestApp, (app) =>
  app
    ? Effect.succeed(app)
    : Effect.fail(
        new UnavailableError({ message: "Application context unavailable." }),
      ),
);

export const runPublic = <Op extends Operation>(
  operation: Op,
  input: Op["input"]["Type"],
) =>
  Effect.flatMap(requireRequestApp, (app) =>
    app.invoke(operation, input).pipe(Effect.mapError(toHttpError)),
  );

export const runAuthed = <Op extends Operation>(
  operation: Op,
  input: Op["input"]["Type"],
) =>
  Effect.flatMap(requireRequestApp, (app) =>
    Effect.flatMap(Principal, (actor) =>
      app
        .invoke(operation, input, actor, { preAuthenticated: true })
        .pipe(Effect.mapError(toHttpError)),
    ),
  );

/** Handler for an operation whose input is entirely in the path. */
export const fromPath =
  <Op extends Operation>(operation: Op) =>
  (request: { readonly params: Op["input"]["Type"] }) =>
    runAuthed(operation, request.params);
