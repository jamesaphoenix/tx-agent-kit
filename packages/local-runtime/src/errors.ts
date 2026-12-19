import { Schema } from "effect";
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

export type LocalRuntimeFailure =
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

export const causeMessage = (cause: object | string | number | boolean | null | undefined): string => {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  if (cause && typeof cause === "object" && "message" in cause) {
    const maybeMessage = Reflect.get(cause, "message");
    if (typeof maybeMessage === "string") return maybeMessage;
  }
  return String(cause);
};

export const causeCode = (
  cause: object | string | number | boolean | null | undefined,
): string | undefined => {
  if (cause && typeof cause === "object" && "code" in cause) {
    const maybeCode = Reflect.get(cause, "code");
    if (typeof maybeCode === "string") return maybeCode;
  }
  return undefined;
};
