import { WorktreeState } from "@tx-agent-kit/local-runtime";
import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { CliExecution } from "../execution";
import { parseInputPayload } from "../input";
import { emitCommandOutput } from "../output";
import { rootBaseCommand } from "../root";
import type { OperationSubcommand } from "./operation-command";
import { inputFlag } from "./run-operation";

const makeJobsDrainSubcommand = (actionName: string): OperationSubcommand => {
  const fields: Record<string, Flag.Flag<Option.Option<string>>> = {
    tenantId: Flag.String("tenantId").pipe(
      Flag.withAlias("tenant-id"),
      Flag.optional,
    ),
  };
  return Command.make(
    actionName,
    {
      input: inputFlag,
      fields,
    },
    (config) =>
      Effect.gen(function* () {
        const shared = yield* rootBaseCommand;
        const payload = yield* parseInputPayload(config.input);
        const tenantFromField = Option.getOrUndefined(
          config.fields.tenantId ?? Option.none(),
        );
        const tenantFromInput =
          typeof payload.tenantId === "string" ? payload.tenantId : undefined;
        const tenantId =
          Option.getOrUndefined(shared.org) ??
          tenantFromField ??
          tenantFromInput;
        const state = yield* WorktreeState;
        const exec = yield* CliExecution;
        const root = Option.isSome(shared.profile)
          ? ""
          : yield* state.repositoryRoot();
        const result = yield* exec.drainJobs(root, {
          profile: Option.getOrUndefined(shared.profile),
          persona: shared.persona,
          tenantId,
          yes: shared.yes,
          dryRun: shared.dryRun,
        });
        yield* emitCommandOutput("jobs drain", result, shared);
      }),
  ).pipe(
    Command.withDescription("Drain pending local or remote outbox/email jobs"),
  );
};

export const jobsDrainSubcommand = makeJobsDrainSubcommand("drain");
