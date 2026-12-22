import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import {
  cliCatalog,
  findCliOperationById,
  kebabToCamel,
  operationJsonSchemas,
  operationSummary,
} from "../catalog";
import { CliCommandError } from "../errors";
import { CliExecution } from "../execution";
import { emitCommandOutput } from "../output";
import { rootBaseCommand } from "../root";
import { inputFlag, runOperation } from "./run-operation";

const formatCapabilitiesHuman = (
  items: readonly {
    readonly command: string;
    readonly id: string;
    readonly method: string;
    readonly access: string;
  }[],
): string =>
  items
    .map(
      (item) =>
        `${item.command.padEnd(28)} ${item.id.padEnd(26)} ${item.method.padEnd(6)} ${item.access}`,
    )
    .join("\n");

const makeDiscoveryGroupCommand = <const Name extends "ops" | "api">(
  groupName: Name,
) => {
  const listCmd = Command.make(
    "list",
    {
      staticOnly: Flag.Boolean("static").pipe(
        Flag.withDefault(false),
        Flag.withDescription(
          "List static CLI catalog without booting local runtime or contacting remote API",
        ),
      ),
    },
    (config) =>
      Effect.gen(function* () {
        const shared = yield* rootBaseCommand;
        if (config.staticOnly) {
          const items = cliCatalog().map(operationSummary);
          yield* emitCommandOutput(
            `${groupName} list`,
            items,
            shared,
            formatCapabilitiesHuman,
          );
          return;
        }
        const exec = yield* CliExecution;
        const items = yield* exec.discoverCapabilities({
          profile: Option.getOrUndefined(shared.profile),
          persona: shared.persona,
          tenantId: Option.getOrUndefined(shared.org),
          workspaceId: Option.getOrUndefined(shared.workspace),
        });
        yield* emitCommandOutput(
          `${groupName} list`,
          items,
          shared,
          formatCapabilitiesHuman,
        );
      }),
  ).pipe(
    Command.withDescription("Discover authorised CLI operations"),
  );

  const schemaCmd = Command.make(
    "schema",
    {
      operation: Argument.String("operation").pipe(
        Argument.withDescription("Operation ID to inspect"),
      ),
      staticOnly: Flag.Boolean("static").pipe(
        Flag.withDefault(false),
        Flag.withDescription("Inspect static schema without live capability check"),
      ),
    },
    (config) =>
      Effect.gen(function* () {
        const shared = yield* rootBaseCommand;
        const op = findCliOperationById(config.operation);
        if (!op) {
          return yield* new CliCommandError({
              code: "UNKNOWN_OPERATION",
              message: `Unknown operation: ${config.operation}`,
            });
        }
        if (!config.staticOnly) {
          const exec = yield* CliExecution;
          const live = yield* exec.discoverCapabilities({
            profile: Option.getOrUndefined(shared.profile),
            persona: shared.persona,
            tenantId: Option.getOrUndefined(shared.org),
            workspaceId: Option.getOrUndefined(shared.workspace),
          });
          if (!live.some((item) => item.id === op.id)) {
            return yield* new CliCommandError({
                code: "FORBIDDEN_OPERATION",
                message:
                  "Operation is not available to this identity/context.",
              });
          }
        }
        yield* emitCommandOutput(
          `${groupName} schema`,
          operationJsonSchemas(op),
          shared,
        );
      }),
  ).pipe(
    Command.withDescription("Emit JSON Schema for an operation's input and output"),
  );

  const callCmd = Command.make(
    "call",
    {
      operation: Argument.String("operation").pipe(
        Argument.withDescription("Operation ID to execute"),
      ),
      input: inputFlag,
      field: Flag.KeyValuePair("field").pipe(
        Flag.withDefault<Record<string, string>>({}),
        Flag.withDescription("Field key=value override(s)"),
      ),
    },
    (config) =>
      Effect.gen(function* () {
        const shared = yield* rootBaseCommand;
        const op = findCliOperationById(config.operation);
        if (!op) {
          return yield* new CliCommandError({
              code: "UNKNOWN_OPERATION",
              message: `Unknown operation: ${config.operation}`,
            });
        }
        const fields = Object.entries(config.field).map(
          ([name, value]) => [kebabToCamel(name), value] as const,
        );
        yield* runOperation(
          `${groupName} call`,
          op,
          shared,
          config.input,
          fields,
          "--field cursor=",
        );
      }),
  ).pipe(
    Command.withDescription("Invoke an operation by ID with structured JSON input"),
  );

  return Command.make(groupName).pipe(
    Command.withDescription(
      groupName === "ops"
        ? "Discover, inspect, and invoke authorised application operations"
        : "Alias for ops (discover, inspect, and invoke authorised operations)",
    ),
    Command.withSubcommands([listCmd, schemaCmd, callCmd]),
  );
};

export const opsCommand = makeDiscoveryGroupCommand("ops");
export const apiCommand = makeDiscoveryGroupCommand("api");
