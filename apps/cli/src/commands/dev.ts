import {
  LOCAL_PERSONAS,
  LocalDoctor,
  WorktreeState,
  type RuntimeStatusSnapshot,
} from "@tx-agent-kit/local-runtime";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { CliExecution } from "../execution";
import { emitCommandOutput } from "../output";
import { rootBaseCommand } from "../root";
import { reportDoctor } from "./doctor-report";

const formatDevStatusHuman = (status: RuntimeStatusSnapshot): string =>
  [
    `Status:          ${status.runtime ? "running" : "stopped"}`,
    `Services:        ${status.runtime?.services.join(", ") ?? "none"}`,
    `Root:            ${status.root}`,
    `Postgres Schema: ${status.postgresSchema ?? "not provisioned"}`,
    `API URL:         ${status.apiUrl ?? "not configured"}`,
    `Web URL:         ${status.webUrl ?? "not configured"}`,
    `DevTools MCP:    ${status.devtoolsMcpUrl ?? "not configured"}`,
    `Persona:         ${status.persona} (seeded: ${status.seeded ? "yes" : "no"})`,
    `Organization:    ${status.organization ?? "none"}`,
    `Workspace:       ${status.workspace ?? "none"}`,
  ].join("\n");

const devStatusCommand = Command.make("status", {}, () =>
  Effect.gen(function* () {
    const shared = yield* rootBaseCommand;
    const state = yield* WorktreeState;
    const doctor = yield* LocalDoctor;
    const root = yield* state.repositoryRoot();
    const snapshot = yield* doctor.readStatusSnapshot(root, shared.persona);
    yield* emitCommandOutput("dev status", snapshot, shared, {
      formatHuman: formatDevStatusHuman,
    });
  }),
).pipe(
  Command.withDescription(
    "Read-only status of local worktree runtime, ports, DB schema, and DevTools MCP",
  ),
);

const devSeedCommand = Command.make(
  "seed",
  {
    all: Flag.Boolean("all").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Seed all local personas (owner, admin, member)"),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      const shared = yield* rootBaseCommand;
      const state = yield* WorktreeState;
      const exec = yield* CliExecution;
      const root = yield* state.repositoryRoot();
      const seeded = yield* exec.seedPersonas(
        root,
        config.all ? LOCAL_PERSONAS : [shared.persona],
      );
      yield* emitCommandOutput("dev seed", { root, seeded }, shared);
    }),
).pipe(
  Command.withDescription(
    "Explicitly seed local development personas, organization, workspace, and credits",
  ),
);

const devDoctorCommand = Command.make("doctor", {}, () =>
  Effect.gen(function* () {
    const shared = yield* rootBaseCommand;
    const state = yield* WorktreeState;
    const doctor = yield* LocalDoctor;
    const root = yield* state.repositoryRoot();
    const report = yield* doctor.runDoctor(root);
    yield* reportDoctor("dev doctor", report, shared);
  }),
).pipe(
  Command.withDescription(
    "Run read-only local worktree health and readiness diagnostics",
  ),
);

const devResetCommand = Command.make("reset", {}, () =>
  Effect.gen(function* () {
    const shared = yield* rootBaseCommand;
    const state = yield* WorktreeState;
    const exec = yield* CliExecution;
    const root = yield* state.repositoryRoot();
    const outcome = yield* exec.resetLocal(root, shared.yes);
    yield* emitCommandOutput("dev reset", outcome, shared);
  }),
).pipe(
  Command.withDescription("Reset local worktree database and persona state (requires --yes)"),
);

export const devCommand = Command.make("dev").pipe(
  Command.withDescription("Local worktree development status, seeding, diagnostics, and reset"),
  Command.withSubcommands([
    devStatusCommand,
    devSeedCommand,
    devDoctorCommand,
    devResetCommand,
  ]),
);
