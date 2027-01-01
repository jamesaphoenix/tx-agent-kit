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
import { emitCommandOutput, type SharedCliOptions } from "../output";
import { rootBaseCommand } from "../root";
import { inputFlag, runOperation } from "./run-operation";

const operationArgument = Argument.String("operation").pipe(
  Argument.withDescription("The id of an operation, such as createWorkspace"),
);

const staticFlag = Flag.Boolean("static").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Read the catalog without asking what this identity may do"),
);

const findOperation = (id: string) => {
  const operation = findCliOperationById(id);
  return operation
    ? Effect.succeed(operation)
    : Effect.fail(
        new CliCommandError({
          code: "UNKNOWN_OPERATION",
          message: `Unknown operation: ${id}`,
        }),
      );
};

/** The operations that this identity may use here. */
const availableOperations = (shared: SharedCliOptions) =>
  CliExecution.use((execution) =>
    execution.discoverCapabilities({
      profile: Option.getOrUndefined(shared.profile),
      persona: shared.persona,
      tenantId: Option.getOrUndefined(shared.org),
      workspaceId: Option.getOrUndefined(shared.workspace),
    }),
  );

const formatOperationList = (
  operations: ReadonlyArray<{
    readonly command: string;
    readonly id: string;
    readonly method: string;
    readonly access: string;
  }>,
) =>
  operations
    .map(
      ({ command, id, method, access }) =>
        `${command.padEnd(28)} ${id.padEnd(26)} ${method.padEnd(6)} ${access}`,
    )
    .join("\n");

const listCommand = Command.make("list", { static: staticFlag }, (flags) =>
  Effect.gen(function* () {
    const shared = yield* rootBaseCommand;
    const items = flags.static
      ? cliCatalog().map(operationSummary)
      : yield* availableOperations(shared);
    yield* emitCommandOutput("api list", items, shared, {
      formatHuman: formatOperationList,
    });
  }),
).pipe(Command.withDescription("List the operations"));

const schemaCommand = Command.make(
  "schema",
  { operation: operationArgument, static: staticFlag },
  (config) =>
    Effect.gen(function* () {
      const shared = yield* rootBaseCommand;
      const operation = yield* findOperation(config.operation);
      if (!config.static) {
        const available = yield* availableOperations(shared);
        if (!available.some(({ id }) => id === operation.id))
          return yield* new CliCommandError({
            code: "FORBIDDEN_OPERATION",
            message: "Operation is not available to this identity/context.",
          });
      }
      yield* emitCommandOutput("api schema", operationJsonSchemas(operation), shared);
    }),
).pipe(Command.withDescription("Print the JSON Schema of an operation's input and output"));

const callCommand = Command.make(
  "call",
  {
    operation: operationArgument,
    input: inputFlag,
    field: Flag.KeyValuePair("field").pipe(
      Flag.withDefault<Record<string, string>>({}),
      Flag.withDescription("One field, as name=value. Can be given several times"),
    ),
  },
  ({ operation, input, field }) =>
    Effect.gen(function* () {
      const fields = Object.entries(field).map(
        ([name, value]) => [kebabToCamel(name), value] as const,
      );
      yield* runOperation({
        label: "api call",
        operation: yield* findOperation(operation),
        shared: yield* rootBaseCommand,
        input,
        fields,
        cursorFlag: "--field cursor=",
      });
    }),
).pipe(Command.withDescription("Run an operation by its id"));

export const apiCommand = Command.make("api").pipe(
  Command.withDescription("List, inspect and run the operations of the application"),
  Command.withSubcommands([listCommand, schemaCommand, callCommand]),
);
