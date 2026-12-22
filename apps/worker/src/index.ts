// Starts the worker: the repeating work in background.ts and, with TEMPORAL_ENABLED=true, the
// Temporal workers in temporal.ts. SIGINT and SIGTERM stop it after the steps that are running.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { project } from "@tx-agent-kit/config";
import {
  captureServerException,
  openNodeAppEnv,
  readDatabaseUrls,
  readSettings,
  type DomainError,
} from "@tx-agent-kit/runtime";
import { Cause, Deferred, Effect, Exit } from "effect";
import { runBackground } from "./background";
import { readTemporalConfig } from "./config";
import type { Dispatch } from "./dispatch";
import { processLogger } from "./logger";
import { runTemporal } from "./temporal";

// Read before anything starts: a missing setting ends the process, and Node prints which one.
const urls = readDatabaseUrls();
const given = readSettings();
const settings = {
  OTEL_SERVICE_NAME: `${project.slug}-${given.ENVIRONMENT}-worker`,
  ...given,
};
const temporal =
  settings.TEMPORAL_ENABLED === "true"
    ? readTemporalConfig(settings)
    : undefined;

const reportFailure = (cause: Cause.Cause<DomainError>) =>
  Effect.logError("The worker stopped with an error", cause).pipe(
    Effect.andThen(
      Effect.promise(() =>
        captureServerException(settings, {
          errorType: "NativeProcessFailed",
          message: "A native process stopped with an error",
          tags: { process: "worker" },
        }),
      ),
    ),
  );

/** Never wins its race. When the worker stops, for any reason, it ends the process a minute later. */
const stopDeadline = Effect.never.pipe(
  Effect.onInterrupt(() =>
    Effect.logError("The worker did not stop within a minute").pipe(
      Effect.andThen(Effect.sync((): void => process.exit(1))),
      Effect.delay("1 minute"),
      Effect.forkDetach,
    ),
  ),
);

const worker = Effect.gen(function* () {
  const { env } = yield* Effect.acquireRelease(
    Effect.sync(() => openNodeAppEnv({ urls, overrides: settings })),
    ({ dispose }) => Effect.promise(dispose),
  );
  const dispatch = yield* Deferred.make<Dispatch>();
  const parts = temporal
    ? [
        runBackground(env, Deferred.await(dispatch)),
        runTemporal(env, temporal, dispatch),
      ]
    : [runBackground(env)];
  yield* Effect.logInfo("The worker has started");
  return yield* Effect.raceAllFirst([
    ...parts.map(Effect.tapCause(reportFailure)),
    stopDeadline,
  ]);
}).pipe(Effect.scoped);

worker.pipe(
  Effect.provide(processLogger(settings.ENVIRONMENT)),
  NodeRuntime.runMain({
    disableErrorReporting: true,
    // Being told to stop is not a failure.
    teardown: (exit, onExit) =>
      onExit(Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause) ? 1 : 0),
  }),
);
