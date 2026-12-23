import {
  redactDatabaseUrlsInText,
  type LocalRuntimeFailure,
} from "@tx-agent-kit/local-runtime";
import { errorText, type DomainError } from "@tx-agent-kit/runtime";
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

/** An operation that could not be completed also says why, because the terminal is all there is. */
const messageOf = (error: CliFailure | CliError.CliError) =>
  error._tag === "DomainError" && error.cause !== undefined
    ? `${error.message}: ${errorText(error.cause)}`
    : error.message;

export const formatErrorDetails = (error: CliFailure | CliError.CliError) => ({
  code: "code" in error && typeof error.code === "string" ? error.code : error._tag,
  message: redactDatabaseUrlsInText(messageOf(error)),
  silent: error._tag === "CliCommandError" && error.silent === true,
});
