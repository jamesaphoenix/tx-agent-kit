import { Context, Effect, FileSystem, Layer, Option, Path, Schema } from "effect";
import { LocalRuntimeError } from "./errors.ts";
import { decodeJsonText, readFileIfExists } from "./files.ts";

export const ENVIRONMENTS = ["local", "staging", "prod"] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

const Telemetry = Schema.Struct({
  mode: Schema.Literals(["console", "local", "gcp", "off"]),
});
export type TelemetryMode = (typeof Telemetry.Type)["mode"];

const ExecutionFile = Schema.Struct({
  version: Schema.Literal(1),
  temporal: Schema.NullOr(Schema.Boolean),
});
const ObservabilityFile = Schema.Struct({
  version: Schema.Literal(1),
  environments: Schema.Struct({
    local: Schema.optionalKey(Telemetry),
    staging: Schema.optionalKey(Telemetry),
    prod: Schema.optionalKey(Telemetry),
  }),
});

/** What a project decides once, with `pnpm run setup`. */
export interface Choices {
  /** Whether it uses Temporal, or null while nobody has decided. */
  readonly temporal: boolean | null;
  /** Where each environment sends its telemetry. */
  readonly telemetry: (typeof ObservabilityFile.Type)["environments"];
}

const executionNotes = ({ temporal }: Choices) => [
  `Temporal decision: ${temporal === null ? "undecided" : temporal ? "enabled" : "disabled"}.`,
  "Worker types when enabled: rendering, agent-runtime. Temporal service is externally provisioned.",
];
const observabilityNotes = ({ telemetry }: Choices) => [
  `Observability decisions: ${ENVIRONMENTS.map((name) => `${name}: ${telemetry[name]?.mode ?? "undecided"}`).join(", ")}.`,
  "Ask the user about an undecided environment. For staging and prod, recommend gcp: a Collector on their own hardware that writes to Google Cloud. Choose off only when they say so.",
];

/** Replaces what stands between the markers of a decision, or adds both at the end. */
const writeNotes = (text: string, decision: string, notes: readonly string[]) => {
  const start = `<!-- ${decision}:decision:start -->`;
  const end = `<!-- ${decision}:decision:end -->`;
  const block = [start, ...notes, end].join("\n");
  const from = text.indexOf(start);
  const to = text.indexOf(end, from);
  return from === -1 || to === -1
    ? `${text}\n${block}\n`
    : text.slice(0, from) + block + text.slice(to + end.length);
};

export interface ProjectChoicesService {
  readonly read: (root: string) => Effect.Effect<Choices, LocalRuntimeError>;
  /** Saves them for the code, and in AGENTS.md for the agents that work on the project. */
  readonly save: (
    root: string,
    choices: Choices,
  ) => Effect.Effect<void, LocalRuntimeError>;
}

/** The choices are committed, unlike everything in state/. */
export class ProjectChoices extends Context.Service<
  ProjectChoices,
  ProjectChoicesService
>()("@tx-agent-kit/local-runtime/choices/ProjectChoices") {
  static readonly Live = Layer.effect(
    this,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const readJson = <S extends Schema.Top>(
        root: string,
        name: string,
        schema: S,
        missing: S["Type"],
      ) =>
        readFileIfExists(fs, path.join(root, name)).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.succeed(missing),
              onSome: (text) => decodeJsonText(schema, text, name),
            }),
          ),
        );
      const write = (root: string, name: string, text: string) =>
        fs.writeFileString(path.join(root, name), text).pipe(
          Effect.mapError(
            ({ message }) =>
              new LocalRuntimeError({
                code: "FS_WRITE_FAILED",
                message: `Failed to write ${name}: ${message}`,
              }),
          ),
        );
      const writeJson = <A>(root: string, name: string, value: A) =>
        write(root, name, `${JSON.stringify(value, null, 2)}\n`);

      const read = (root: string) =>
        Effect.gen(function* () {
          const { temporal } = yield* readJson(
            root,
            "execution.config.json",
            ExecutionFile,
            { version: 1, temporal: null },
          );
          const { environments } = yield* readJson(
            root,
            "observability.config.json",
            ObservabilityFile,
            { version: 1, environments: {} },
          );
          return { temporal, telemetry: environments };
        });

      const save = (root: string, choices: Choices) =>
        Effect.gen(function* () {
          const instructions = yield* readFileIfExists(
            fs,
            path.join(root, "AGENTS.md"),
          );
          yield* writeJson(root, "execution.config.json", {
            version: 1,
            temporal: choices.temporal,
          });
          yield* writeJson(root, "observability.config.json", {
            version: 1,
            environments: choices.telemetry,
          });
          yield* write(
            root,
            "AGENTS.md",
            writeNotes(
              writeNotes(
                Option.getOrElse(instructions, () => ""),
                "execution",
                executionNotes(choices),
              ),
              "observability",
              observabilityNotes(choices),
            ),
          );
        });

      return { read, save };
    }),
  );
}
