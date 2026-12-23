import * as NodeServices from "@effect/platform-node/NodeServices";
import { Layer, Logger } from "effect";
import { FetchHttpClient } from "effect/http";
import { ProjectChoices } from "./choices.ts";
import { LocalDatabase } from "./database.ts";
import { DevRuntime } from "./dev.ts";
import { LocalDoctor } from "./doctor.ts";
import { LocalInfra } from "./infra.ts";
import { ProcessSupervisor } from "./process.ts";
import { LocalSeed } from "./seed.ts";
import { WorktreeState } from "./state.ts";

/** What DevRuntime and LocalDoctor are built from. */
export const LocalServicesLive = LocalSeed.Live.pipe(
  Layer.provideMerge(LocalDatabase.Live),
  Layer.provideMerge(LocalInfra.Live),
  Layer.provideMerge(
    Layer.mergeAll(WorktreeState.Live, ProjectChoices.Live, ProcessSupervisor.Live),
  ),
  Layer.provideMerge(
    Layer.mergeAll(
      NodeServices.layer,
      FetchHttpClient.layer,
      // Stdout holds only the answer of a command.
      Layer.succeed(Logger.LogToStderr, true),
    ),
  ),
);

/** Every service of this package, for the CLI and the scripts. */
export const LocalRuntimeLive = Layer.mergeAll(
  DevRuntime.Live,
  LocalDoctor.Live,
).pipe(Layer.provideMerge(LocalServicesLive));
