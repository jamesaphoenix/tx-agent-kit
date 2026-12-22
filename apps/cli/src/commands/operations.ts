import { WorktreeState } from "@tx-agent-kit/local-runtime";
import { FileSystem, Stdio } from "effect";
import { Command } from "effect/cli";
import { groupCliOperations } from "../catalog";
import type { CliFailure } from "../errors";
import { CliExecution } from "../execution";
import { CliOutputWriter } from "../output";
import { jobsDrainSubcommand } from "./jobs-drain";
import { type OperationSubcommand, buildOperationSubcommand } from "./operation-command";

const buildOperationGroupCommands = () => {
  const grouped = groupCliOperations();
  const commands: Command.Command<
    string,
    {},
    {},
    CliFailure,
    | CliExecution
    | CliOutputWriter
    | WorktreeState
    | FileSystem.FileSystem
    | Stdio.Stdio
    | Command.CommandContext<"tx-kit">
  >[] = [];

  for (const [groupName, ops] of grouped) {
    const subcommands: OperationSubcommand[] = ops.map((operation) => {
      const actionName = operation.command.split(" ")[1] ?? operation.id;
      if (groupName === "jobs" && actionName === "drain") {
        return jobsDrainSubcommand;
      }
      return buildOperationSubcommand(actionName, operation);
    });
    const groupCmd = Command.make(groupName).pipe(
      Command.withDescription(`${groupName} operations`),
      Command.withSubcommands(subcommands),
    );
    commands.push(groupCmd);
  }
  return commands;
};

export const operationGroupCommands = buildOperationGroupCommands();
