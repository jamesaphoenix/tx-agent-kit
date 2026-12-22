import {
  LOCAL_PERSONAS,
  LocalDoctor,
  LocalRuntimeError,
  WorktreeState,
  isLocalPersona,
  type LocalPersona,
  type RuntimeStatusSnapshot,
} from "@tx-agent-kit/local-runtime";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { CliExecution } from "../execution";
import { emitCommandOutput } from "../output";
import { rootBaseCommand } from "../root";
import { reportDoctor } from "./doctor-report";

interface DevStatusPayload extends RuntimeStatusSnapshot {
  readonly running: boolean;
  readonly services: readonly {
    readonly name: string;
    readonly kind: "api" | "worker" | "web" | "mcp";
    readonly running: boolean;
    readonly url: string | null;
  }[];
  readonly ports: {
    readonly api: number;
    readonly web: number;
    readonly dispatcher: number;
    readonly devtoolsMcp: number | null;
  } | null;
}

const buildDevStatusPayload = (
  snapshot: RuntimeStatusSnapshot,
): DevStatusPayload => ({
  ...snapshot,
  running: snapshot.runtime !== null,
  services: snapshot.runtime
    ? [
        ...snapshot.workers.map((name) => ({
          name,
          kind: name === "api" ? ("api" as const) : ("worker" as const),
          running: true,
          url: name === "api" ? snapshot.apiUrl : null,
        })),
        {
          name: "web",
          kind: "web" as const,
          running: true,
          url: snapshot.webUrl,
        },
        ...(snapshot.devtoolsMcpUrl
          ? [
              {
                name: "devtools-mcp",
                kind: "mcp" as const,
                running: true,
                url: snapshot.devtoolsMcpUrl,
              },
            ]
          : []),
      ]
    : [],
  ports: snapshot.worktree
    ? {
        api: snapshot.worktree.ports.api,
        web: snapshot.worktree.ports.web,
        dispatcher: snapshot.worktree.ports.dispatcher,
        devtoolsMcp: snapshot.devtoolsMcpPort,
      }
    : null,
});

const formatDevStatusHuman = (status: DevStatusPayload): string => {
  const lines = [
    `Status:          ${status.running ? "running" : "stopped"}`,
    `Root:            ${status.root}`,
    `Postgres Schema: ${status.postgresSchema ?? "not provisioned"}`,
    `API URL:         ${status.apiUrl ?? "not configured"}`,
    `Web URL:         ${status.webUrl ?? "not configured"}`,
    `DevTools MCP:    ${status.devtoolsMcpUrl ?? "not running"}`,
    `Services:        ${status.services.length > 0 ? status.services.map((s) => s.name).join(", ") : "none"}`,
    `Persona:         ${status.persona} (seeded: ${status.seeded ? "yes" : "no"})`,
    `Organization:    ${status.organization ?? "none"}`,
    `Workspace:       ${status.workspace ?? "none"}`,
  ];
  return lines.join("\n");
};

const devStatusCommand = Command.make("status", {}, () =>
  Effect.gen(function* () {
    // Strictly read-only: only reads config and state manifests, never seeds or mutates storage.
    const shared = yield* rootBaseCommand;
    const state = yield* WorktreeState;
    const doctor = yield* LocalDoctor;
    const root = yield* state.repositoryRoot();
    const snapshot = yield* doctor.readStatusSnapshot(root, shared.persona);
    const payload = buildDevStatusPayload(snapshot);
    yield* emitCommandOutput("dev status", payload, shared, formatDevStatusHuman);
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
      let personas: readonly LocalPersona[];
      if (config.all) {
        personas = LOCAL_PERSONAS;
      } else {
        if (!isLocalPersona(shared.persona)) {
          return yield* new LocalRuntimeError({
              code: "INVALID_PERSONA",
              message: "Expected owner, admin or member persona.",
            });
        }
        personas = [shared.persona];
      }
      const seeded = yield* exec.seedPersonas(root, personas);
      const primary = seeded[seeded.length - 1];
      yield* emitCommandOutput(
        "dev seed",
        {
          mode: "local",
          root,
          seeded,
          persona: primary?.persona ?? shared.persona,
          organization: primary?.organization ?? null,
          workspace: primary?.workspace ?? null,
        },
        shared,
      );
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
