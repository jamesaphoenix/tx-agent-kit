import { Console, Effect, Schema } from "effect";
import { NodeRuntime } from "@effect/platform-node";
import {
  LocalRuntimeError,
  LocalRuntimeLive,
  ProcessSupervisor,
  WorktreeState,
} from "@tx-agent-kit/local-runtime";

const SeedResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Struct({
    seeded: Schema.Array(
      Schema.Struct({
        persona: Schema.String,
        organization: Schema.NullOr(Schema.String),
        workspace: Schema.NullOr(Schema.String),
      }),
    ),
  }),
});

const program = Effect.gen(function* () {
  const state = yield* WorktreeState;
  const processes = yield* ProcessSupervisor;
  const root = yield* state.repositoryRoot();
  const stdout = yield* processes.runCommandOutput(
    "pnpm",
    ["--silent", "cli", "dev", "seed", "--all", "--json"],
    { cwd: root },
  );
  const parsed = yield* Schema.decodeEffect(
    Schema.fromJsonString(SeedResponseSchema),
  )(stdout).pipe(
    Effect.mapError(
      (error) =>
        new LocalRuntimeError({
          code: "INVALID_SEED_OUTPUT",
          message: `Failed to parse seed response: ${error.message}`,
        }),
    ),
  );
  for (const entry of parsed.data.seeded) {
    yield* Console.log(
      `${entry.persona}: ${entry.organization ?? "none"} / ${entry.workspace ?? "none"}`,
    );
  }
});

program.pipe(Effect.provide(LocalRuntimeLive), NodeRuntime.runMain);
