import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { NodeServices } from "@effect/platform-node";
import { DevRuntime } from "./dev.ts";
import { LocalDoctor } from "./doctor.ts";
import { LocalInfra } from "./infra.ts";
import { ProcessSupervisor } from "./process.ts";
import { LocalSeed } from "./seed.ts";
import { WorktreeState } from "./state.ts";

export * from "./errors.ts";
export * from "./state.ts";
export * from "./process.ts";
export * from "./infra.ts";
export * from "./seed.ts";
export * from "./doctor.ts";
export * from "./dev.ts";
export * from "./devtools.ts";

const BasePlatformLayer = Layer.mergeAll(
  NodeServices.layer,
  FetchHttpClient.layer,
);

const CoreServicesLayer = Layer.mergeAll(
  WorktreeState.Live,
  ProcessSupervisor.Live,
).pipe(Layer.provideMerge(BasePlatformLayer));

const InfraAndSeedLayer = Layer.mergeAll(
  LocalInfra.Live,
  LocalSeed.Live,
).pipe(Layer.provideMerge(CoreServicesLayer));

/** Complete Effect 4 local-runtime service layer for CLI and thin script entry points. */
export const LocalRuntimeLive = Layer.mergeAll(
  DevRuntime.Live,
  LocalDoctor.Live,
).pipe(Layer.provideMerge(InfraAndSeedLayer));
