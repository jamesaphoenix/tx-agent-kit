import { Effect, Schema } from "effect";
import type {} from "effect/http-api";

export const DomainErrorCode = Schema.Literals([
  "invalid",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "unavailable",
]);
export type DomainErrorCode = typeof DomainErrorCode.Type;

const DOMAIN_ERROR_STATUS: Readonly<Record<DomainErrorCode, number>> = {
  invalid: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  unavailable: 503,
};

export class ValidationError extends Schema.TaggedError<ValidationError>()(
  "ValidationError",
  {
    message: Schema.String,
    field: Schema.optional(Schema.String),
  },
  { httpApiStatus: 400 },
) {
  static readonly httpApiStatus = 400 as const;
  readonly httpApiStatus = 400 as const;
  readonly code = "invalid" as const;
}

export class AuthenticationError extends Schema.TaggedError<AuthenticationError>()(
  "AuthenticationError",
  {
    message: Schema.String,
  },
  { httpApiStatus: 401 },
) {
  static readonly httpApiStatus = 401 as const;
  readonly httpApiStatus = 401 as const;
  readonly code = "unauthorized" as const;
}

export class InsufficientCreditsError extends Schema.TaggedError<InsufficientCreditsError>()(
  "InsufficientCreditsError",
  {
    message: Schema.String,
    required: Schema.optional(Schema.Number),
    available: Schema.optional(Schema.Number),
  },
  { httpApiStatus: 402 },
) {
  static readonly httpApiStatus = 402 as const;
  readonly httpApiStatus = 402 as const;
  readonly code = "conflict" as const;
}

export class AuthorizationError extends Schema.TaggedError<AuthorizationError>()(
  "AuthorizationError",
  {
    message: Schema.String,
  },
  { httpApiStatus: 403 },
) {
  static readonly httpApiStatus = 403 as const;
  readonly httpApiStatus = 403 as const;
  readonly code = "forbidden" as const;
}

export class NotFoundError extends Schema.TaggedError<NotFoundError>()(
  "NotFoundError",
  {
    message: Schema.String,
    resource: Schema.optional(Schema.String),
  },
  { httpApiStatus: 404 },
) {
  static readonly httpApiStatus = 404 as const;
  readonly httpApiStatus = 404 as const;
  readonly code = "not_found" as const;
}

export class ConflictError extends Schema.TaggedError<ConflictError>()(
  "ConflictError",
  {
    message: Schema.String,
  },
  { httpApiStatus: 409 },
) {
  static readonly httpApiStatus = 409 as const;
  readonly httpApiStatus = 409 as const;
  readonly code = "conflict" as const;
}

export class RateLimitError extends Schema.TaggedError<RateLimitError>()(
  "RateLimitError",
  {
    message: Schema.String,
    retryAfterSeconds: Schema.optional(Schema.Number),
  },
  { httpApiStatus: 429 },
) {
  static readonly httpApiStatus = 429 as const;
  readonly httpApiStatus = 429 as const;
  readonly code = "unavailable" as const;
}

export class ExternalServiceError extends Schema.TaggedError<ExternalServiceError>()(
  "ExternalServiceError",
  {
    message: Schema.String,
    service: Schema.optional(Schema.String),
  },
  { httpApiStatus: 502 },
) {
  static readonly httpApiStatus = 502 as const;
  readonly httpApiStatus = 502 as const;
  readonly code = "unavailable" as const;
}

export class DatabaseError extends Schema.TaggedError<DatabaseError>()(
  "DatabaseError",
  {
    message: Schema.String,
  },
  { httpApiStatus: 503 },
) {
  static readonly httpApiStatus = 503 as const;
  readonly httpApiStatus = 503 as const;
  readonly code = "unavailable" as const;
}

export class UnavailableError extends Schema.TaggedError<UnavailableError>()(
  "UnavailableError",
  {
    message: Schema.String,
  },
  { httpApiStatus: 503 },
) {
  static readonly httpApiStatus = 503 as const;
  readonly httpApiStatus = 503 as const;
  readonly code = "unavailable" as const;
}

export const AppHttpErrors = [
  ValidationError,
  AuthenticationError,
  InsufficientCreditsError,
  AuthorizationError,
  NotFoundError,
  ConflictError,
  RateLimitError,
  ExternalServiceError,
  DatabaseError,
  UnavailableError,
] as const;

export type AppError =
  | ValidationError
  | AuthenticationError
  | InsufficientCreditsError
  | AuthorizationError
  | NotFoundError
  | ConflictError
  | RateLimitError
  | ExternalServiceError
  | DatabaseError
  | UnavailableError;

export class DomainError extends Schema.TaggedError<DomainError>()(
  "DomainError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.JsonObject),
    code: DomainErrorCode,
  },
) {
  get httpApiStatus(): number {
    return DOMAIN_ERROR_STATUS[this.code];
  }
}

const isDomainError = Schema.is(DomainError);

export const failure = (code: DomainErrorCode, message: string): DomainError =>
  new DomainError({ code, message });

export function toHttpError(error: DomainError | AppError): AppError {
  if (!isDomainError(error)) return error;
  switch (error.code) {
    case "invalid":
      return new ValidationError({ message: error.message });
    case "unauthorized":
      return new AuthenticationError({ message: error.message });
    case "forbidden":
      return new AuthorizationError({ message: error.message });
    case "not_found":
      return new NotFoundError({ message: error.message });
    case "conflict":
      return new ConflictError({ message: error.message });
    case "unavailable":
      return new UnavailableError({ message: error.message });
  }
}

function jsonCause<Cause>(cause: Cause): Schema.JsonObject | undefined {
  try {
    const value = JSON.parse(
      JSON.stringify(
        cause instanceof Error
          ? { ...cause, name: cause.name, message: cause.message }
          : cause,
      ),
    );
    return Schema.decodeUnknownSync(Schema.JsonObject)(value);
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
