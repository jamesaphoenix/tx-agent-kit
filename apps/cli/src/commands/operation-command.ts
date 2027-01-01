import type { Operation } from "@tx-agent-kit/application";
import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { camelToKebab } from "../catalog";
import { rootBaseCommand } from "../root";
import { inputFlag, runOperation } from "./run-operation";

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

/** One flag for each input field, in camelCase or kebab-case. */
const fieldFlags = (operation: Operation) =>
  Object.fromEntries(
    Object.keys(operation.input.fields)
      .filter((name) => !RESERVED_FLAG_NAMES.has(name))
      .map((name) => {
        const flag = Flag.String(name).pipe(Flag.optional);
        const alias = camelToKebab(name);
        return [
          name,
          alias === name || RESERVED_FLAG_NAMES.has(alias)
            ? flag
            : flag.pipe(Flag.withAlias(alias)),
        ];
      }),
  );

/** The command of one operation, such as `balance` in `credits balance`. */
export const operationCommand = (operation: Operation) =>
  Command.make(
    operation.command.split(" ")[1] ?? operation.id,
    { input: inputFlag, fields: fieldFlags(operation) },
    ({ input, fields }) =>
      Effect.gen(function* () {
        yield* runOperation({
          label: operation.command,
          operation,
          shared: yield* rootBaseCommand,
          input,
          fields: Object.entries(fields).flatMap(([name, value]) =>
            Option.isSome(value) ? [[name, value.value] as const] : [],
          ),
          cursorFlag: "--cursor ",
        });
      }),
  ).pipe(
    Command.withDescription(`${operation.method} ${operation.path} (${operation.id})`),
  );
