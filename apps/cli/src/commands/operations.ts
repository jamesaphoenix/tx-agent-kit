import { Command } from "effect/cli";
import { groupCliOperations } from "../catalog";
import { operationCommand } from "./operation-command";

export const operationGroupCommands = Object.entries(groupCliOperations()).map(
  ([group, operations]) =>
    Command.make(group).pipe(
      Command.withDescription(`${group} operations`),
      Command.withSubcommands(operations.map(operationCommand)),
    ),
);
