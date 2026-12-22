import {
  captureServerException,
  traceCarrier,
  type ServerErrorCaptureInput,
} from "@tx-agent-kit/runtime";
import type { CleanupStep } from "./resilience";
import { nativeTraceHeaders } from "./telemetry";

interface Environment {
  readonly environment: string;
}

/**
 * Tells Sentry about a native job or process that failed for good. Send fixed text: the message
 * of a job's own error may quote what the user typed.
 */
export const reportFailure = (
  { environment }: Environment,
  failure: Pick<ServerErrorCaptureInput, "errorType" | "message" | "tags">,
) =>
  captureServerException(
    { ...process.env, ENVIRONMENT: environment },
    { ...failure, trace: traceCarrier(new Headers(nativeTraceHeaders())) ?? null },
  );

/** Reports a process that is about to exit with an error. Put it first, before a step can hang. */
export const reportFailedExit = (
  config: Environment,
  exitCode: 0 | 1,
  name: string,
): CleanupStep => ({
  name: "sentry.report",
  run: async () => {
    if (exitCode === 1)
      await reportFailure(config, {
        errorType: "NativeProcessFailed",
        message: "A native process stopped with an error",
        tags: { process: name },
      });
  },
  flush: true,
});

/** Reports a job event that Temporal did not take before its retries ran out. */
export const reportUndeliveredJob = (config: Environment) =>
  reportFailure(config, {
    errorType: "NativeDeliveryFailed",
    message: "Temporal did not accept a native job event for five days",
  });
