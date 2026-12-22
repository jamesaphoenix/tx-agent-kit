import { RequestValidation } from "@tx-agent-kit/application/api";
import { ValidationError } from "@tx-agent-kit/runtime/errors";
import { Effect } from "effect";
import { HttpApiMiddleware } from "effect/http-api";

/** A malformed request is the caller's mistake; a malformed response is ours and stays a 500. */
export const RequestValidationLive = HttpApiMiddleware.layerSchemaErrorTransform(
  RequestValidation,
  (error) =>
    error.kind === "Body" || error.kind === "ResponseHeaders"
      ? Effect.fail(error)
      : Effect.fail(new ValidationError({ message: error.cause.message })),
);
