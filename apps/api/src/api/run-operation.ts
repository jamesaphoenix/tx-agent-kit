import type { createApplication, Operation } from "@tx-agent-kit/application";
import { Principal } from "@tx-agent-kit/application/api";
import {
  UnavailableError,
  ValidationError,
  toHttpError,
} from "@tx-agent-kit/runtime/errors";
import { Context, Effect, Schema } from "effect";
import { HttpServerRequest } from "effect/http";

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

interface ListQuery {
  readonly fromSearchParams: (
    input: URLSearchParams,
  ) => Effect.Effect<object, { readonly message: string }>;
}

/**
 * Handler for a list whose query string also carries filters, such as `filter.status.eq=open`.
 * The domain's list query reads them, and the operation's input schema checks the result.
 */
export const fromFilteredList =
  <Op extends Operation>(operation: Op, listQuery: ListQuery) =>
  (request: { readonly params: object }) =>
    Effect.gen(function* () {
      const { url } = yield* HttpServerRequest.HttpServerRequest;
      const query = yield* listQuery.fromSearchParams(
        new URL(url, "http://localhost").searchParams,
      );
      return yield* Schema.decodeUnknownEffect(Schema.toType(operation.input))({
        ...request.params,
        ...query,
      });
    }).pipe(
      Effect.mapError((error) => new ValidationError({ message: error.message })),
      Effect.flatMap((input) => runAuthed(operation, input)),
    );

/** Handler for an operation whose input is entirely in the path. */
export const fromPath =
  <Op extends Operation>(operation: Op) =>
  (request: { readonly params: Op["input"]["Type"] }) =>
    runAuthed(operation, request.params);
