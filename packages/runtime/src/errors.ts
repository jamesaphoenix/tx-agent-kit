import type { QueryError, QueryExecutionError } from "@tx-agent-kit/query";
import { Effect, Schema } from "effect";
import type {} from "effect/http-api";

export const DomainErrorCode = Schema.Literals([
  "invalid",
  "unauthorized",
  "forbidden",
  "not_found",
  "module_disabled",
  "conflict",
  "rate_limited",
  "unavailable",
]);
export type DomainErrorCode = typeof DomainErrorCode.Type;

const HTTP_STATUS = {
  invalid: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  module_disabled: 404,
  conflict: 409,
  rate_limited: 429,
  unavailable: 503,
} as const satisfies Record<DomainErrorCode, number>;

/** What an operation fails with. `cause` can quote what a user typed, so it is never sent or logged. */
export class DomainError extends Schema.TaggedError<DomainError>()(
  "DomainError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.JsonObject),
    code: DomainErrorCode,
  },
) {
  get httpApiStatus(): number {
    return HTTP_STATUS[this.code];
  }
}

const isDomainError = Schema.is(DomainError);

export const failure = (code: DomainErrorCode, message: string): DomainError =>
  new DomainError({ code, message });

/** A filter or cursor that makes no sense is the caller's mistake, a failed query is ours. */
export const listFailure = (
  error: QueryError | QueryExecutionError,
): DomainError =>
  failure(
    error._tag === "QueryError" ? "invalid" : "unavailable",
    error.message,
  );

// What the API answers: one class for each code above.

export class ValidationError extends Schema.TaggedError<ValidationError>()(
  "ValidationError",
  { code: Schema.tag("invalid"), message: Schema.String },
  { httpApiStatus: HTTP_STATUS.invalid },
) {}

export class AuthenticationError extends Schema.TaggedError<AuthenticationError>()(
  "AuthenticationError",
  { code: Schema.tag("unauthorized"), message: Schema.String },
  { httpApiStatus: HTTP_STATUS.unauthorized },
) {}

export class AuthorizationError extends Schema.TaggedError<AuthorizationError>()(
  "AuthorizationError",
  { code: Schema.tag("forbidden"), message: Schema.String },
  { httpApiStatus: HTTP_STATUS.forbidden },
) {}

export class NotFoundError extends Schema.TaggedError<NotFoundError>()(
  "NotFoundError",
  { code: Schema.tag("not_found"), message: Schema.String },
  { httpApiStatus: HTTP_STATUS.not_found },
) {}

export class ModuleDisabledError extends Schema.TaggedError<ModuleDisabledError>()(
  "ModuleDisabledError",
  { code: Schema.tag("module_disabled"), message: Schema.String },
  { httpApiStatus: HTTP_STATUS.module_disabled },
) {}

export class ConflictError extends Schema.TaggedError<ConflictError>()(
  "ConflictError",
  { code: Schema.tag("conflict"), message: Schema.String },
  { httpApiStatus: HTTP_STATUS.conflict },
) {}

export class RateLimitError extends Schema.TaggedError<RateLimitError>()(
  "RateLimitError",
  { code: Schema.tag("rate_limited"), message: Schema.String },
  { httpApiStatus: HTTP_STATUS.rate_limited },
) {}

export class UnavailableError extends Schema.TaggedError<UnavailableError>()(
  "UnavailableError",
  { code: Schema.tag("unavailable"), message: Schema.String },
  { httpApiStatus: HTTP_STATUS.unavailable },
) {}

const HttpErrors = {
  invalid: ValidationError,
  unauthorized: AuthenticationError,
  forbidden: AuthorizationError,
  not_found: NotFoundError,
  module_disabled: ModuleDisabledError,
  conflict: ConflictError,
  rate_limited: RateLimitError,
  unavailable: UnavailableError,
} as const satisfies Record<DomainErrorCode, Schema.Top>;

export const AppHttpErrors = Object.values(HttpErrors);

export type AppError = (typeof AppHttpErrors)[number]["Type"];

export const toHttpError = ({ code, message }: DomainError): AppError =>
  new HttpErrors[code]({ message });

const encodeHttpError = Schema.encodeSync(Schema.Union(AppHttpErrors));

/** Answers a failure outside the typed API in the same shape as the API's own errors. */
export const failureResponse = (
  code: DomainErrorCode,
  message: string,
): Response =>
  Response.json(encodeHttpError(toHttpError(failure(code, message))), {
    status: HTTP_STATUS[code],
  });

function jsonCause<Cause>(cause: Cause): Schema.JsonObject | undefined {
  try {
    return Schema.decodeSync(Schema.fromJsonString(Schema.JsonObject))(
      JSON.stringify(
        cause instanceof Error
          ? { ...cause, name: cause.name, message: cause.message }
          : cause,
      ),
    );
  } catch {
    return undefined;
  }
}

export const fromCause = <Cause>(cause: Cause): DomainError => {
  if (isDomainError(cause)) return cause;
  const status =
    typeof cause === "object" && cause !== null && "statusCode" in cause
      ? cause.statusCode
      : undefined;
  const code: DomainErrorCode =
    status === 400
      ? "invalid"
      : status === 401
        ? "unauthorized"
        : status === 403
          ? "forbidden"
          : status === 404
            ? "not_found"
            : status === 409
              ? "conflict"
              : "unavailable";
  const serializedCause = jsonCause(cause);
  return new DomainError({
    code,
    message:
      cause instanceof Error
        ? cause.message
        : "Unable to complete the operation",
    ...(serializedCause !== undefined ? { cause: serializedCause } : {}),
  });
};

export const required = <A>(
  value: A | undefined,
  message: string,
): Effect.Effect<A, DomainError> =>
  value === undefined
    ? Effect.fail(failure("not_found", message))
    : Effect.succeed(value);
