import { NoFields, RequestValidation } from "@tx-agent-kit/application/api";
import { ValidationError } from "@tx-agent-kit/runtime/errors";
import { Effect, Layer, Result, Schema } from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiError } from "effect/http-api";

const decodeNoFields = Schema.decodeUnknownEffect(NoFields);

const refuse = ({ message }: Schema.SchemaError) => Effect.fail(new ValidationError({ message }));

export const RequestValidationLive = Layer.succeed(RequestValidation, (httpEffect, { endpoint }) =>
  Effect.gen(function* () {
    // Effect checks the query of an endpoint that declares one, and otherwise ignores it.
    if (endpoint.query === undefined) {
      const query = yield* HttpServerRequest.ParsedSearchParams;
      yield* Effect.catch(decodeNoFields(query), refuse);
    }
    // A malformed request is the caller's mistake; a malformed response is ours and stays a 500.
    return yield* Effect.catchFilter(
      httpEffect,
      (error) =>
        HttpApiError.HttpApiSchemaError.is(error) &&
        error.kind !== "Body" &&
        error.kind !== "ResponseHeaders"
          ? Result.succeed(error.cause)
          : Result.fail(error),
      refuse,
    );
  }),
);
