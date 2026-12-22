import {
  redactDatabaseUrlsInText,
  type LocalRuntimeFailure,
} from "@tx-agent-kit/local-runtime";
import type { DomainError } from "@tx-agent-kit/runtime";
import { Schema } from "effect";
import type { CliError } from "effect/cli";

export class CliCommandError extends Schema.TaggedError<CliCommandError>()(
  "CliCommandError",
  {
    code: Schema.String,
    message: Schema.String,
    silent: Schema.optional(Schema.Boolean),
  },
) {}

export class RemoteTransportError extends Schema.TaggedError<RemoteTransportError>()(
  "RemoteTransportError",
  {
    code: Schema.String,
    status: Schema.optional(Schema.Number),
    message: Schema.String,
  },
) {}

export type CliFailure =
  | CliCommandError
  | LocalRuntimeFailure
  | RemoteTransportError
  | DomainError;

export const formatErrorDetails = (
  error: CliFailure | CliError.CliError,
): {
  readonly code: string;
  readonly message: string;
  readonly silent: boolean;
} => {
  if (error._tag === "CliCommandError") {
    return {
      code: error.code,
      message: redactDatabaseUrlsInText(error.message),
      silent: error.silent === true,
    };
  }
  if ("code" in error && typeof error.code === "string") {
    return {
      code: error.code,
      message: redactDatabaseUrlsInText(error.message),
      silent: false,
    };
  }
  return {
    code: error._tag,
    message: redactDatabaseUrlsInText(error.message),
    silent: false,
  };
};
