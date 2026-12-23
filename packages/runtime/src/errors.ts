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

/**
 * What an operation fails with. The caller reads `message` when the mistake is theirs. `cause` is the
 * error behind it, for the log and Sentry only (see safe-errors.ts).
 */
export class DomainError extends Schema.TaggedError<DomainError>()(
  "DomainError",
  {
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
    code: DomainErrorCode,
  },
) {
  get httpApiStatus(): number {
    return HTTP_STATUS[this.code];
  }
}

const isDomainError = Schema.is(DomainError);

/** A failure in our own words. Pass on the error behind it, or nobody can see the reason. */
export const failure = <Cause>(
  code: DomainErrorCode,
  message: string,
  cause?: Cause,
): DomainError =>
  new DomainError({ code, message, ...(cause === undefined ? {} : { cause }) });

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

/**
 * Answers a mistake of the caller outside the typed API, in the same shape as the API's own errors.
 * A failure of ours is not for a handler to answer: it throws, and `observeHttp` does the rest.
 */
export const failureResponse = (
  code: Exclude<DomainErrorCode, "unavailable">,
  message: string,
  status: number = HTTP_STATUS[code],
): Response =>
  Response.json(encodeHttpError(toHttpError(failure(code, message))), { status });

/** What a caller hears of a failure of ours. The reason is in the log. */
export const unavailableResponse = (status: number = HTTP_STATUS.unavailable): Response =>
  Response.json(
    encodeHttpError(
      new UnavailableError({
        message: "The service is temporarily unavailable. Please try again.",
      }),
    ),
    { status },
  );

/** Turns whatever something else threw into a failure of ours, which keeps it as its cause. */
export const fromCause = <Cause>(cause: Cause): DomainError =>
  isDomainError(cause)
    ? cause
    : failure("unavailable", "Unable to complete the operation", cause);

export const required = <A>(
  value: A | undefined,
  message: string,
): Effect.Effect<A, DomainError> =>
  value === undefined
    ? Effect.fail(failure("not_found", message))
    : Effect.succeed(value);
