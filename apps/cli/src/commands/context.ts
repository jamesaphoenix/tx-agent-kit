import { LocalDoctor, WorktreeState } from "@tx-agent-kit/local-runtime";
import { Effect, Option } from "effect";
import { Command } from "effect/cli";
import { CliExecution } from "../execution";
import { emitCommandOutput } from "../output";
import { rootBaseCommand } from "../root";

const contextSetCommand = Command.make("set", {}, () =>
  Effect.gen(function* () {
    const shared = yield* rootBaseCommand;
    const state = yield* WorktreeState;
    const exec = yield* CliExecution;
    const root = yield* state.repositoryRoot();
    const outcome = yield* exec.setContext(root, {
      persona: shared.persona,
      tenantId: Option.getOrUndefined(shared.org),
      workspaceId: Option.getOrUndefined(shared.workspace),
    });
    yield* emitCommandOutput("context set", outcome, shared);
  }),
).pipe(Command.withDescription("Persist active organization and workspace for the local persona"));

const contextShowCommand = Command.make("show", {}, () =>
  Effect.gen(function* () {
    const shared = yield* rootBaseCommand;
    const state = yield* WorktreeState;
    const doctor = yield* LocalDoctor;
    const root = yield* state.repositoryRoot();
    const snapshot = yield* doctor.readStatusSnapshot(root, shared.persona);
    yield* emitCommandOutput(
      "context show",
      {
        persona: snapshot.persona,
        organization: snapshot.organization,
        workspace: snapshot.workspace,
        seeded: snapshot.seeded,
      },
      shared,
    );
  }),
).pipe(Command.withDescription("Display active local persona context (read-only)"));

export const contextCommand = Command.make("context").pipe(
  Command.withDescription("Inspect or update active local organization and workspace context"),
  Command.withSubcommands([contextSetCommand, contextShowCommand]),
);
