import type { createApplication, Implementation } from "@tx-agent-kit/application";
import { Principal } from "@tx-agent-kit/application/api";
import { UnavailableError, toHttpError } from "@tx-agent-kit/runtime/errors";
import { Context, Effect } from "effect";

export const RequestApp = Context.Reference<
  ReturnType<typeof createApplication> | undefined
>("@tx-agent-kit/api/api/run-operation/RequestApp", { defaultValue: () => undefined });

export const requestApp = Effect.flatMap(RequestApp, (app) =>
  app
    ? Effect.succeed(app)
    : Effect.fail(
        new UnavailableError({ message: "Application context unavailable." }),
      ),
);

export const runPublic = <Input, Output>(
  operation: Implementation<Input, Output>,
  input: NoInfer<Input>,
) =>
  Effect.flatMap(requestApp, (app) =>
    app.invoke(operation, input).pipe(Effect.mapError(toHttpError)),
  );

export const runAuthed = <Input, Output>(
  operation: Implementation<Input, Output>,
  input: NoInfer<Input>,
) =>
  Effect.flatMap(requestApp, (app) =>
    Effect.flatMap(Principal, (actor) =>
      app
        .invoke(operation, input, actor, { preAuthenticated: true })
        .pipe(Effect.mapError(toHttpError)),
    ),
  );

/** Handler for an operation whose input is entirely in the path. */
export const fromPath =
  <Input, Output>(operation: Implementation<Input, Output>) =>
  (request: { readonly params: Input }) =>
    runAuthed(operation, request.params);
