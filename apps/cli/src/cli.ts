import {
  LocalDoctor,
  LocalRuntimeLive,
  ProcessSupervisor,
  WorktreeState,
} from "@tx-agent-kit/local-runtime";
import { Effect, Layer, Stdio } from "effect";
import { CliConfig, Command } from "effect/cli";
import { authCommand } from "./commands/auth";
import { contextCommand } from "./commands/context";
import { devCommand } from "./commands/dev";
import { operationGroupCommands } from "./commands/operations";
import { opsCommand, apiCommand } from "./commands/ops";
import { setupCommand } from "./commands/setup";
import { formatErrorDetails } from "./errors";
import { CliExecution } from "./execution";
import { CLI_VERSION, CliOutputWriter } from "./output";
import { rootBaseCommand } from "./root";

const rootCommand = rootBaseCommand.pipe(
  Command.withSubcommands([
    {
      group: "Development",
      commands: [devCommand, contextCommand, setupCommand],
    },
    {
      group: "Operations",
      commands: [opsCommand, apiCommand],
    },
    {
      group: "Authentication",
      commands: [authCommand],
    },
    {
      group: "Resources",
      commands: operationGroupCommands,
    },
  ]),
);

export const CliConfigLayer = CliConfig.layer();

export const CliLiveLayer = Layer.mergeAll(
  CliExecution.Live,
  CliOutputWriter.Live,
).pipe(
  Layer.provideMerge(LocalRuntimeLive),
  Layer.provideMerge(CliConfigLayer),
);

export const runCliWithArgs = (
  args: readonly string[],
): Effect.Effect<
  void,
  never,
  | Command.Environment
  | CliExecution
  | CliOutputWriter
  | WorktreeState
  | LocalDoctor
  | ProcessSupervisor
> =>
  Command.runWith(rootCommand, {
    version: CLI_VERSION,
    renderErrors: false,
  })(args).pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        const details = formatErrorDetails(error);
        if (!details.silent) {
          const writer = yield* CliOutputWriter;
          const commandLabel = args.filter((arg) => !arg.startsWith("-")).slice(0, 2).join(" ");
          const humanMode = args.includes("--human") && !args.includes("--json");
          if (humanMode) {
            yield* writer.writeStderr(`Error [${details.code}]: ${details.message}\n`);
          } else {
            yield* writer.writeStderr(
              `${JSON.stringify(
                {
                  ok: false,
                  error: {
                    code: details.code,
                    message: details.message,
                  },
                  meta: {
                    command: commandLabel,
                    version: CLI_VERSION,
                  },
                },
                null,
                2,
              )}\n`,
            );
          }
        }
        yield* Effect.sync(() => {
          process.exitCode = 1;
        });
      }),
    ),
  );

export const runCliMain = (): Effect.Effect<
  void,
  never,
  Layer.Success<typeof CliLiveLayer>
> =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio;
    const args = yield* stdio.args;
    yield* runCliWithArgs(args);
  });
