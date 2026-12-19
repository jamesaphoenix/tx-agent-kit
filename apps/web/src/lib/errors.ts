import { QueryError } from "@tx-agent-kit/query";
import type { AppError } from "@tx-agent-kit/runtime/errors";
import { Schema } from "effect";
import { HttpApiClientError } from "effect/http-api";

export class UiError extends Schema.TaggedError<UiError>()("UiError", {
  code: Schema.String,
  message: Schema.String,
  field: Schema.optional(Schema.String),
}) {}

export type KnownClientError =
  | UiError
  | AppError
  | HttpApiClientError.HttpApiClientError
  | QueryError
  | Error
  | { readonly message: string; readonly code?: string | undefined };

const isUiError = Schema.is(UiError);
const isQueryError = Schema.is(QueryError);
const isHttpApiClientError = Schema.is(HttpApiClientError.HttpApiClientError);

export function toUiError(error: KnownClientError): UiError {
  if (isUiError(error)) {
    return error;
  }
  if (isQueryError(error)) {
    return new UiError({
      code: error.code,
      message: error.message,
    });
  }
  if (isHttpApiClientError(error)) {
    const statusLabel =
      error.status !== undefined ? ` (HTTP ${error.status})` : "";
    return new UiError({
      code: error.kind,
      message: `Request failed${statusLabel}: ${error.kind}`,
    });
  }
  if (error instanceof Error) {
    return new UiError({
      code: error.name || "Error",
      message: error.message || "An unexpected error occurred.",
    });
  }
  const code =
    "_tag" in error && typeof error._tag === "string"
      ? error._tag
      : error.code ?? "Error";
  const field =
    "field" in error && typeof error.field === "string"
      ? error.field
      : undefined;
  return new UiError({
    code,
    message: error.message || "Unable to complete request.",
    ...(field !== undefined ? { field } : {}),
  });
}

export function formatErrorMessage(error: KnownClientError): string {
  return toUiError(error).message;
}
