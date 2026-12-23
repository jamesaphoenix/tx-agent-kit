// Runs the worker: the repeating work in background.ts and, with TEMPORAL_ENABLED=true, the
// Temporal workers in temporal.ts. SIGINT and SIGTERM stop it after the steps that are running.
import { runProcess } from "@tx-agent-kit/runtime/process";
import { Deferred } from "effect";
import { runBackground } from "./background";
import { readTemporalConfig } from "./config";
import type { Dispatch } from "./dispatch";
import { runTemporal } from "./temporal";

runProcess("worker", (env) => {
  if (env.TEMPORAL_ENABLED !== "true") return [runBackground(env)];
  const dispatch = Deferred.makeUnsafe<Dispatch>();
  return [
    runBackground(env, Deferred.await(dispatch)),
    runTemporal(env, readTemporalConfig(env), dispatch),
  ];
});
