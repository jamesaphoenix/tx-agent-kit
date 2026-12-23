// Passes on what Temporal's SDK logs, so that it goes where our own log goes.
import { DefaultLogger, type LogEntry } from "@temporalio/worker";
import { Cause, Effect } from "effect";

const LEVELS = {
  TRACE: "Trace",
  DEBUG: "Debug",
  INFO: "Info",
  WARN: "Warn",
  ERROR: "Error",
} as const satisfies Record<LogEntry["level"], string>;

/** What to keep beside the text and the error. The other details can hold the input of a job. */
const DETAILS = new Set([
  "sdkComponent",
  "taskQueue",
  "namespace",
  "workflowId",
  "workflowRunId",
  "runId",
  "workflowType",
  "activityId",
  "activityType",
  "attempt",
  "state",
  "durationMs",
]);

export const temporalLogger = (log: (entry: Effect.Effect<void>) => void) =>
  new DefaultLogger("INFO", ({ level, message, meta: { error, ...details } = {} }) =>
    log(
      Effect.logWithLevel(LEVELS[level])(
        message,
        error === undefined ? Cause.empty : Cause.fail(error),
      ).pipe(
        Effect.annotateLogs(
          Object.fromEntries(Object.entries(details).filter(([key]) => DETAILS.has(key))),
        ),
      ),
    ),
  );
