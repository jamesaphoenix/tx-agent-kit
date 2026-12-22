import type { Operation } from "@tx-agent-kit/application";
import { WorktreeState } from "@tx-agent-kit/local-runtime";
import { Effect, FileSystem, Option, Stdio } from "effect";
import { Command, Flag } from "effect/cli";
import { camelToKebab } from "../catalog";
import type { CliFailure } from "../errors";
import type { CliExecution } from "../execution";
import type { CliOutputWriter } from "../output";
import { rootBaseCommand } from "../root";
import { inputFlag, runOperation } from "./run-operation";

export type OperationSubcommand = Command.Command<
  string,
  {
    readonly input: Option.Option<string>;
    readonly fields: { readonly [key: string]: Option.Option<string> };
  },
  {},
  CliFailure,
  | CliExecution
  | CliOutputWriter
  | WorktreeState
  | FileSystem.FileSystem
  | Stdio.Stdio
  | Command.CommandContext<"tx-kit">
>;

const RESERVED_FLAG_NAMES = new Set([
  "input",
  "org",
  "workspace",
  "profile",
  "persona",
  "yes",
  "dry-run",
  "json",
  "human",
  "help",
  "version",
]);

export const buildOperationSubcommand = (
  actionName: string,
  operation: Operation,
): OperationSubcommand => {
  const fieldsConfig: Record<string, Flag.Flag<Option.Option<string>>> = {};
  for (const fieldName of Object.keys(operation.input.fields)) {
    if (RESERVED_FLAG_NAMES.has(fieldName)) continue;
    const kebab = camelToKebab(fieldName);
    const base = Flag.String(fieldName);
    const withAlias =
      kebab !== fieldName && !RESERVED_FLAG_NAMES.has(kebab)
        ? base.pipe(Flag.withAlias(kebab))
        : base;
    fieldsConfig[fieldName] = withAlias.pipe(Flag.optional);
  }

  return Command.make(
    actionName,
    {
      input: inputFlag,
      fields: fieldsConfig,
    },
    (config) =>
      Effect.gen(function* () {
        const shared = yield* rootBaseCommand;
        const fields = Object.entries(config.fields).flatMap(([name, value]) =>
          Option.isSome(value) ? [[name, value.value] as const] : [],
        );
        yield* runOperation(
          operation.command,
          operation,
          shared,
          config.input,
          fields,
          "--cursor ",
        );
      }),
  ).pipe(
    Command.withDescription(`${operation.method} ${operation.path} (${operation.id})`),
  );
};
