import {
  captureServerException,
  fromCause,
  traceCarrier,
  type SentryConfig,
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

const FAILED_RUNS_BEFORE_REPORT = 5;

/**
 * Runs the steps of a job that repeats. The next run is the retry, so a step is reported once, when
 * it has failed five runs in a row, and again only after it has worked in between.
 */
export const repeatedSteps = (config: SentryConfig) => {
  const failedRuns = new Map<string, number>();
  /** `id` tells apart steps that run once per shard or row. It is left out of reports. */
  return async <A>(
    step: string,
    action: () => Promise<A>,
    id = "",
  ): Promise<A> => {
    const key = `${step}:${id}`;
    try {
      const result = await action();
      failedRuns.delete(key);
      return result;
    } catch (error) {
      const failures = (failedRuns.get(key) ?? 0) + 1;
      failedRuns.set(key, failures);
      if (failures === FAILED_RUNS_BEFORE_REPORT)
        await captureServerException(config, {
          errorType: "WorkerStepFailed",
          message: `${step} failed five times in a row`,
          tags: { step, code: fromCause(error).code },
        });
      throw error;
    }
  };
};
export type RepeatedStep = ReturnType<typeof repeatedSteps>;
