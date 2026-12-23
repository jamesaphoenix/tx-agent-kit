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

export const formatErrorDetails = (error: CliFailure | CliError.CliError) => ({
  code: "code" in error && typeof error.code === "string" ? error.code : error._tag,
  message: redactDatabaseUrlsInText(error.message),
  silent: error._tag === "CliCommandError" && error.silent === true,
});
