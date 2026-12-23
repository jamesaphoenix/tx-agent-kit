import type { AppError } from "@tx-agent-kit/runtime/errors";
import { Cause, Option, Schema } from "effect";
import { HttpApiClientError } from "effect/http-api";

export class UiError extends Schema.TaggedError<UiError>()("UiError", {
  code: Schema.String,
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

/** What a query or a command of this app can fail with. */
export type KnownClientError =
  | UiError
  | AppError
  | HttpApiClientError.HttpApiClientError
  | Error;

const isHttpApiClientError = Schema.is(HttpApiClientError.HttpApiClientError);

const unexpected = "Something went wrong. Please try again.";
export const noAnswer = "The server did not answer. Check your connection and try again.";

/** The sentence to show for a failure. The API's own errors come with one. */
export function formatErrorMessage(error: KnownClientError): string {
  if (!isHttpApiClientError(error))
    return error.message || unexpected;
  const { kind, status } = error;
  if (status !== undefined)
    return status >= 500
      ? "The service is temporarily unavailable. Please try again."
      : `This request was refused (HTTP ${status}).`;
  return kind === "TransportError"
    ? noAnswer
    : "This page and the server do not understand each other. Reload the page and try again.";
}

/** The sentence to show for a query that failed. */
export const formatFailure = (cause: Cause.Cause<KnownClientError>): string =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => unexpected,
    onSome: formatErrorMessage,
  });
