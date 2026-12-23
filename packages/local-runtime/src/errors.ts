import { Predicate, Schema } from "effect";
import type * as PlatformError from "effect/PlatformError";

export class LocalRuntimeError extends Schema.TaggedError<LocalRuntimeError>()(
  "LocalRuntimeError",
  {
    code: Schema.String,
    message: Schema.String,
    details: Schema.optional(Schema.String),
  },
) {}

export class ProcessFailedError extends Schema.TaggedError<ProcessFailedError>()(
  "ProcessFailedError",
  {
    program: Schema.String,
    exitCode: Schema.Number,
    message: Schema.String,
  },
) {}

export class WorktreeOwnershipError extends Schema.TaggedError<WorktreeOwnershipError>()(
  "WorktreeOwnershipError",
  {
    root: Schema.String,
    message: Schema.String,
  },
) {}

export class LockError extends Schema.TaggedError<LockError>()("LockError", {
  target: Schema.String,
  code: Schema.optional(Schema.String),
  message: Schema.String,
}) {}

export class ReadinessTimeoutError extends Schema.TaggedError<ReadinessTimeoutError>()(
  "ReadinessTimeoutError",
  {
    label: Schema.String,
    url: Schema.String,
    message: Schema.String,
  },
) {}

/** Everything these services fail with. A PlatformError names the file and what went wrong with it. */
export type LocalRuntimeFailure =
  | PlatformError.PlatformError
  | LocalRuntimeError
  | ProcessFailedError
  | WorktreeOwnershipError
  | LockError
  | ReadinessTimeoutError;

export const isPlatformNotFound = (
  error: PlatformError.PlatformError,
): boolean => error.reason._tag === "NotFound";

export const isPlatformAlreadyExists = (
  error: PlatformError.PlatformError,
): boolean => error.reason._tag === "AlreadyExists";

export const formatErrorMessage = (error: {
  readonly message?: string | undefined;
}): string =>
  typeof error.message === "string" && error.message.length > 0
    ? error.message
    : String(error);

/** Message of a thrown value, whatever was thrown. */
export const causeMessage = <T>(cause: T): string => {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  if (Predicate.hasProperty(cause, "message") && typeof cause.message === "string") {
    return cause.message;
  }
  return String(cause);
};

/** Node-style string `code` of a thrown value, if it has one. */
export const causeCode = <T>(cause: T): string | undefined =>
  Predicate.hasProperty(cause, "code") && typeof cause.code === "string"
    ? cause.code
    : undefined;
