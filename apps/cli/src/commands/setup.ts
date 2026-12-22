import {
  LocalDoctor,
  ProcessSupervisor,
  WorktreeState,
} from "@tx-agent-kit/local-runtime";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { emitCommandOutput } from "../output";
import { rootBaseCommand } from "../root";
import { reportDoctor } from "./doctor-report";

const setupStatusCommand = Command.make("status", {}, () =>
  Effect.gen(function* () {
    const shared = yield* rootBaseCommand;
    const state = yield* WorktreeState;
    const root = yield* state.repositoryRoot();
    const execution = yield* state.readExecutionConfiguration(root);
    const observability = yield* state.readObservabilityConfiguration(root);
    const missing = execution.temporal === null ? ["temporal"] : [];
    yield* emitCommandOutput(
      "setup status",
      { database: "postgres" as const, execution, observability, missing },
      shared,
    );
  }),
).pipe(Command.withDescription("Show saved execution and observability setup choices"));

const setupDoctorCommand = Command.make(
  "doctor",
  {
    environment: Flag.Literals("environment", [
      "local",
      "staging",
      "prod",
    ]).pipe(
      Flag.withDefault("local"),
      Flag.withDescription("Target environment to check"),
    ),
    connect: Flag.Boolean("connect").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Run read-only connectivity checks with injected secrets"),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      const shared = yield* rootBaseCommand;
      const state = yield* WorktreeState;
      const root = yield* state.repositoryRoot();
      if (config.environment === "local" && !config.connect) {
        const doctor = yield* LocalDoctor;
        const report = yield* doctor.runDoctor(root);
        yield* reportDoctor("setup doctor", report, shared);
        return;
      }
      const processes = yield* ProcessSupervisor;
      const args = [
        "exec",
        "tsx",
        "scripts/setup.ts",
        "doctor",
        "--environment",
        config.environment,
        ...(config.connect ? ["--connect"] : []),
        ...(shared.json || !shared.human ? ["--json"] : []),
      ];
      yield* processes.runCommand("pnpm", args, { cwd: root });
    }),
).pipe(Command.withDescription("Run setup readiness diagnostics"));

export const setupCommand = Command.make("setup").pipe(
  Command.withDescription("Inspect project setup status and readiness diagnostics"),
  Command.withSubcommands([setupStatusCommand, setupDoctorCommand]),
);
