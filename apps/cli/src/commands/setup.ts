import {
  ENVIRONMENTS,
  LocalDoctor,
  ProjectChoices,
  WorktreeState,
  checkDeployment,
  type Choices,
  type Environment,
  type TelemetryMode,
} from "@tx-agent-kit/local-runtime";
import { Effect, Option } from "effect";
import { Command, Flag, Prompt, TerminalCapabilities } from "effect/cli";
import { CliCommandError } from "../errors";
import { emitCommandOutput } from "../output";
import { rootBaseCommand } from "../root";
import { reportDoctor } from "./doctor-report";

const deployedTelemetry = [
  { value: "gcp", title: "Google Cloud, through a Collector on your own hardware (recommended)" },
  { value: "off", title: "Nowhere" },
] as const;
/** Losing the telemetry of staging or prod has to be a choice, so they cannot send it to a console. */
const telemetryOptions = {
  local: [
    { value: "console", title: "The console" },
    { value: "local", title: "Prometheus, Jaeger and Loki on this machine" },
    { value: "off", title: "Nowhere" },
  ],
  staging: deployedTelemetry,
  prod: deployedTelemetry,
} satisfies Record<Environment, readonly { value: TelemetryMode; title: string }[]>;

const environmentFlag = Flag.Literals("environment", ENVIRONMENTS).pipe(
  Flag.withDefault("local"),
);

/** What is left to do by hand once the choices are saved. */
const nextSteps = (
  environment: Environment,
  { temporal, telemetry }: Choices,
): readonly string[] => {
  const mode = telemetry[environment]?.mode;
  if (environment === "local")
    return [
      ...(temporal
        ? [
            "Start Temporal, for example with temporal server start-dev. The worker looks for it at 127.0.0.1:7233, or at TEMPORAL_ADDRESS.",
          ]
        : []),
      ...(mode === "local"
        ? [
            "Run docker compose up -d and export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4320. See docs/OBSERVABILITY.md.",
          ]
        : []),
      "Run pnpm dev. It creates this checkout's database and test users, and starts the API, the worker and the web app.",
    ];
  const template = `deploy/env/${environment}.env.template`;
  const withSecrets = (command: string) =>
    `OP_VAULT=<vault> op run --env-file=${template} -- ${command}`;
  return [
    `Create three Postgres databases and fill in the 1Password fields that ${template} names. Use direct or session addresses, not a transaction pooler: the worker waits for events with LISTEN.`,
    ...(temporal
      ? [
          `Set TEMPORAL_ENABLED=true in ${template} and uncomment the address, the namespace and the credentials of your Temporal service. See docs/TEMPORAL.md.`,
        ]
      : []),
    ...(mode === "gcp"
      ? ["Give the Collector a Google Cloud project and credentials. See docs/OBSERVABILITY.md."]
      : []),
    `Check the settings: ${withSecrets(`pnpm run setup doctor --environment ${environment} --connect`)}`,
    `Create the tables: ${withSecrets(`pnpm db:migrate ${environment}`)}`,
    "Deploy. See docs/DEPLOYMENT.md.",
  ];
};

const setupStatusCommand = Command.make("status", {}, () =>
  Effect.gen(function* () {
    const shared = yield* rootBaseCommand;
    const state = yield* WorktreeState;
    const choices = yield* ProjectChoices;
    const saved = yield* choices.read(yield* state.repositoryRoot());
    yield* emitCommandOutput("setup status", saved, shared);
  }),
).pipe(Command.withDescription("Show what has been decided"));

const setupDoctorCommand = Command.make(
  "doctor",
  {
    environment: environmentFlag.pipe(
      Flag.withDescription("Which environment to check"),
    ),
    connect: Flag.Boolean("connect").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Also connect to the databases of staging or prod"),
    ),
  },
  ({ environment, connect }) =>
    Effect.gen(function* () {
      const shared = yield* rootBaseCommand;
      const state = yield* WorktreeState;
      const doctor = yield* LocalDoctor;
      const report =
        environment === "local"
          ? yield* doctor.runDoctor(yield* state.repositoryRoot())
          : yield* checkDeployment(environment, { connect });
      yield* reportDoctor("setup doctor", report, shared);
    }),
).pipe(Command.withDescription("Check that an environment is ready. Only reads"));

const formatSetupSteps = ({ steps }: { readonly steps: readonly string[] }) =>
  [
    "Saved. What is left to do:",
    ...steps.map((step, index) => `${index + 1}. ${step}`),
  ].join("\n");

export const setupCommand = Command.make(
  "setup",
  {
    environment: environmentFlag.pipe(
      Flag.withDescription("Which environment the telemetry choice is for"),
    ),
    temporal: Flag.ChoiceWithValue("temporal", [
      ["yes", true],
      ["no", false],
    ]).pipe(
      Flag.optional,
      Flag.withDescription("Whether this project runs jobs on Temporal"),
    ),
    observability: Flag.Literals("observability", [
      "console",
      "local",
      "gcp",
      "off",
    ]).pipe(
      Flag.optional,
      Flag.withDescription("Where the environment sends its telemetry"),
    ),
  },
  ({ environment, temporal, observability }) =>
    Effect.gen(function* () {
      const shared = yield* rootBaseCommand;
      const { canPrompt } = yield* TerminalCapabilities.TerminalCapabilities;
      const asks = canPrompt && !shared.json;
      const state = yield* WorktreeState;
      const choices = yield* ProjectChoices;
      const root = yield* state.repositoryRoot();
      const saved = yield* choices.read(root);

      /** A flag comes first, then what was decided before. Only a person at a terminal is asked. */
      const decide = <A>(
        flag: Option.Option<A>,
        decided: A | null | undefined,
        prompt: Prompt.Prompt<A>,
        usage: string,
      ) => {
        if (Option.isSome(flag)) return Effect.succeed(flag.value);
        if (decided !== null && decided !== undefined) return Effect.succeed(decided);
        return asks
          ? Prompt.run(prompt).pipe(
              Effect.catchTag("QuitError", () =>
                Effect.fail(
                  new CliCommandError({
                    code: "SETUP_CANCELLED",
                    message: "Setup was cancelled. Nothing was changed.",
                  }),
                ),
              ),
            )
          : Effect.fail(
              new CliCommandError({
                code: "CHOICE_MISSING",
                message: `Nobody has decided this yet. Choose ${usage}.`,
              }),
            );
      };

      const usesTemporal = yield* decide(
        temporal,
        saved.temporal,
        Prompt.Confirm({ message: "Run jobs on a Temporal service that you already have?" }),
        "--temporal yes|no",
      );
      const options = telemetryOptions[environment];
      const modes = options.map(({ value }) => value).join("|");
      const mode = yield* decide<TelemetryMode>(
        observability,
        saved.telemetry[environment]?.mode,
        Prompt.Select<TelemetryMode>({
          message: `Where should ${environment} send its telemetry?`,
          choices: options,
        }),
        `--observability ${modes}`,
      );
      if (!options.some(({ value }) => value === mode))
        return yield* new CliCommandError({
          code: "VALIDATION_FAILED",
          message: `Choose --observability ${modes} for ${environment}.`,
        });
      const decision: Choices = {
        temporal: usesTemporal,
        telemetry: { ...saved.telemetry, [environment]: { mode } },
      };
      yield* choices.save(root, decision);
      yield* emitCommandOutput(
        "setup",
        { ...decision, steps: nextSteps(environment, decision) },
        { ...shared, human: shared.human || asks },
        { formatHuman: formatSetupSteps },
      );
    }),
).pipe(
  Command.withDescription(
    "Decide on Temporal and telemetry once, and see what is left to do",
  ),
  Command.withSubcommands([setupStatusCommand, setupDoctorCommand]),
);
