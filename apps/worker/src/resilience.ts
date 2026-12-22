/**
 * Temporal outage resilience for native worker and dispatcher processes.
 *
 * A self-hosted Temporal service can be unavailable for days and then slow for
 * hours. Native processes must wait out a transient outage in-process during
 * startup, and a worker whose run loop ends without a requested shutdown must
 * exit non-zero promptly so the operator's process supervisor restarts it,
 * rather than staying alive with nothing polling.
 *
 * Process control plane only. Workflow code must not import this module: it
 * reads the wall clock and Math.random.
 */

import { Data } from "effect";

/** A thrown value. Catch clauses can throw anything, so this stays open. */
export type Thrown = {} | null | undefined;

export interface BackoffPolicy {
  /** Delay after the first failure. */
  readonly initialDelayMs: number;
  /** Upper bound on any single delay. */
  readonly maxDelayMs: number;
  /** Growth factor per attempt. */
  readonly multiplier: number;
  /** Fraction (0 to 1) of each delay randomised away so hosts do not retry in lockstep. */
  readonly jitterRatio: number;
}

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;

/**
 * Connect, namespace check and Worker.create share one budget. Failures warn
 * for five minutes, then log at error. After 30 minutes the process exits 1 so
 * the supervisor starts a fresh process.
 */
export const TEMPORAL_STARTUP_RETRY = {
  policy: {
    initialDelayMs: SECOND_MS,
    maxDelayMs: 30 * SECOND_MS,
    multiplier: 2,
    jitterRatio: 0.2,
  },
  escalateAfterMs: 5 * MINUTE_MS,
  maxElapsedMs: 30 * MINUTE_MS,
} as const satisfies {
  policy: BackoffPolicy;
  escalateAfterMs: number;
  maxElapsedMs: number;
};

/**
 * Once shutdown starts (a signal arrived or the run loop ended), the process
 * exits within this long even when draining or cleanup hangs, for example a
 * connection close that never returns while Temporal is unreachable.
 */
export const NATIVE_EXIT_BACKSTOP_MS = 60 * SECOND_MS;

/**
 * Upper bound on a best-effort flush (telemetry export) before the process
 * exits. A flush to an unreachable collector must not keep a stopped process
 * alive: on 22 Nov 2026 a product worker logged that it had stopped and stayed
 * up for three days, so its restart policy never fired.
 */
export const NATIVE_EXIT_FLUSH_TIMEOUT_MS = 5 * SECOND_MS;

/** Delay before retry `attempt` (1-based), within [(1 - jitterRatio) * base, base]. */
export const backoffDelayMs = (
  policy: BackoffPolicy,
  attempt: number,
  random: () => number = Math.random,
) => {
  const exponent = Math.max(0, Math.floor(attempt) - 1);
  const base = Math.min(
    policy.maxDelayMs,
    policy.initialDelayMs * policy.multiplier ** exponent,
  );
  const jitter = Math.min(1, Math.max(0, policy.jitterRatio));
  return Math.floor(base - base * jitter * random());
};

/** A shutdown was requested while startup was still waiting for Temporal. */
export class StartupAborted extends Data.TaggedError("StartupAborted")<{
  readonly message: string;
}> {
  override name = "StartupAborted";
  constructor() {
    super({ message: "Native startup aborted by a shutdown request" });
  }
}

/**
 * A ref'd timer: during startup nothing else may hold the event loop open, and
 * an unref'd wait would let the process exit 0 mid-retry.
 */
export const sleepUnlessAborted = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new StartupAborted());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new StartupAborted());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/** gRPC DEADLINE_EXCEEDED, RESOURCE_EXHAUSTED and UNAVAILABLE. */
const transientGrpcCodes = new Set([4, 8, 14]);
const transientMessage =
  /unavailable|deadline.?exceeded|resource.?exhausted|timed? ?out|failed to connect|econnrefused|econnreset|enotfound|eai_again|could not be described|no usable database connection/i;

const grpcCode = (error: Error) =>
  "code" in error && typeof error.code === "number" ? error.code : undefined;

/**
 * Whether an error looks like Temporal, or the network to it, being down or
 * overloaded, rather than a bug that fails identically on every attempt (for
 * example a workflow bundle that does not compile).
 */
export const isTransientTemporalError = (error: Thrown, depth = 0): boolean => {
  if (!(error instanceof Error) || depth > 5) return false;
  if (error.name === "TransportError") return true;
  const code = grpcCode(error);
  if (code !== undefined && transientGrpcCodes.has(code)) return true;
  return (
    transientMessage.test(error.message) ||
    isTransientTemporalError(error.cause, depth + 1)
  );
};

/**
 * Bounded log attributes for a failure. Exception messages and causes are
 * dropped, matching the native SDK logger policy in logger.ts.
 */
export const failureAttributes = <E>(thrown: E) => {
  const error = thrown instanceof Error ? thrown : undefined;
  const code = error ? grpcCode(error) : undefined;
  return {
    errorName: error ? error.name.slice(0, 64) : "NonError",
    ...(code === undefined ? {} : { grpcCode: code }),
    transient: isTransientTemporalError(error),
  };
};

export type NativeLog = (
  severity: "INFO" | "WARN" | "ERROR",
  message: string,
  attributes: Record<string, string | number | boolean>,
) => void;

/** Structured stdout/stderr records in the same shape as the native SDK logger. */
export const nativeProcessLog: NativeLog = (severity, message, attributes) => {
  const line = JSON.stringify({ severity, message, attributes });
  if (severity === "ERROR") console.error(line);
  else if (severity === "WARN") console.warn(line);
  else console.info(line);
};

export interface StartupRetryOptions {
  /** Stable identifier used as a log attribute, for example temporal.connect. */
  readonly operation: string;
  /** Start of the shared budget; pass one value to every startup step. */
  readonly startedAtMs: number;
  /** Aborted when a shutdown is requested. */
  readonly signal?: AbortSignal;
  /** Return false for errors retrying cannot fix. Defaults to retrying everything. */
  readonly isRetryable?: (error: Thrown) => boolean;
  readonly log: NativeLog;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly random?: () => number;
}

/**
 * Run a startup step until it succeeds, waiting with capped jittered backoff.
 * Rejects with the last error when it is not retryable or the shared budget
 * would be exceeded, and with StartupAborted when shutdown is requested.
 */
export const retryStartup = async <T>(
  step: () => Promise<T>,
  options: StartupRetryOptions,
): Promise<T> => {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? sleepUnlessAborted;
  const { policy, escalateAfterMs, maxElapsedMs } = TEMPORAL_STARTUP_RETRY;
  const { operation, signal, log } = options;
  for (let attempt = 1; ; attempt += 1) {
    if (signal?.aborted) throw new StartupAborted();
    try {
      const result = await step();
      if (attempt > 1)
        log("INFO", "Temporal startup step recovered", {
          operation,
          attempts: attempt,
          elapsedMs: now() - options.startedAtMs,
        });
      return result;
    } catch (error) {
      if (error instanceof StartupAborted || signal?.aborted)
        throw new StartupAborted();
      const elapsedMs = now() - options.startedAtMs;
      const attributes = {
        operation,
        attempt,
        elapsedMs,
        ...failureAttributes(error),
      };
      if (options.isRetryable && !options.isRetryable(error)) {
        log(
          "ERROR",
          "Temporal startup failed with an error retrying cannot fix",
          attributes,
        );
        throw error;
      }
      const nextDelayMs = backoffDelayMs(policy, attempt, options.random);
      if (elapsedMs + nextDelayMs > maxElapsedMs) {
        log("ERROR", "Temporal startup is still failing; giving up", {
          ...attributes,
          maxElapsedMs,
        });
        throw error;
      }
      log(
        elapsedMs < escalateAfterMs ? "WARN" : "ERROR",
        "Temporal startup step failed; retrying with backoff",
        { ...attributes, nextDelayMs },
      );
      await sleep(nextDelayMs, signal);
    }
  }
};

/**
 * Wait for a worker's run loop to end and choose the process exit code: 0 only
 * when a shutdown was requested and the worker stopped cleanly. A run loop
 * that fails (for example a namespace describe error while Temporal's database
 * is down) or ends on its own exits 1 so the supervisor restarts the process.
 */
export const superviseWorker = async (options: {
  readonly run: Promise<void>;
  readonly shutdownRequested: () => boolean;
  readonly taskQueue: string;
  readonly log: NativeLog;
}): Promise<0 | 1> => {
  let failure: { error: Thrown } | undefined;
  try {
    await options.run;
  } catch (error) {
    failure = { error };
  }
  const requested = options.shutdownRequested();
  if (requested && !failure) return 0;
  const attributes = {
    taskQueue: options.taskQueue,
    outcome: failure ? "failed" : "stopped",
    ...(failure ? failureAttributes(failure.error) : {}),
  };
  options.log(
    "ERROR",
    requested
      ? "Temporal worker failed during shutdown"
      : "Temporal worker stopped without a requested shutdown; exiting for restart",
    attributes,
  );
  return 1;
};

/**
 * Returns an idempotent arm function. Once armed, the process is forced to exit
 * 1 after `ms` unless it has already exited.
 */
export const exitBackstop = (options: {
  readonly exit: (code: 1) => void;
  readonly log: NativeLog;
  readonly ms?: number;
  readonly setTimer?: (callback: () => void, ms: number) => void;
}) => {
  const ms = options.ms ?? NATIVE_EXIT_BACKSTOP_MS;
  const setTimer =
    options.setTimer ??
    ((callback: () => void, delay: number) => {
      setTimeout(callback, delay);
    });
  let armed = false;
  return () => {
    if (armed) return;
    armed = true;
    setTimer(() => {
      options.log(
        "ERROR",
        "Native process did not exit after shutdown; forcing exit",
        { backstopMs: ms },
      );
      options.exit(1);
    }, ms);
  };
};

type LogAttributes = Record<string, string | number | boolean>;

/**
 * Run a native process's startup and run loop and turn the outcome into its
 * exit code: the loop's own code when it returns, 0 when a shutdown request
 * aborted startup, and 1 for any other failure (for example Temporal staying
 * unavailable past the startup budget), so the supervisor restarts it.
 */
export const exitCodeOfStartup = async (
  startAndRun: () => Promise<0 | 1>,
  options: { readonly log: NativeLog; readonly attributes?: LogAttributes },
): Promise<0 | 1> => {
  try {
    return await startAndRun();
  } catch (error) {
    if (error instanceof StartupAborted) return 0;
    options.log("ERROR", "Native startup failed; exiting for restart", {
      ...options.attributes,
      ...failureAttributes(error),
    });
    return 1;
  }
};

export interface CleanupStep {
  /** Stable identifier used as a log attribute, for example connection.close. */
  readonly name: string;
  readonly run: () => Promise<void>;
  /**
   * A best-effort flush such as a telemetry export: bounded by the flush
   * timeout, and a failure or hang is logged without changing the exit code.
   */
  readonly flush?: boolean;
}

/** Settles `run` within `timeoutMs`, reporting how it ended instead of throwing. */
const settleWithin = async (run: () => Promise<void>, timeoutMs: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = (async (): Promise<"done" | "failed"> => {
    try {
      await run();
      return "done";
    } catch {
      return "failed";
    }
  })();
  const timedOut = new Promise<"timed-out">((resolve) => {
    timer = setTimeout(() => resolve("timed-out"), timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([settled, timedOut]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * The last stage of a native process. Arms the exit backstop first, so a
 * cleanup step that never returns (closing a connection to an unreachable
 * Temporal) still ends the process with 1. Runs every step even when an earlier
 * one fails, bounds flushes, then exits explicitly: native Temporal handles and
 * exporters can keep the event loop alive after the work has stopped, and
 * setting process.exitCode alone would leave a process that polls nothing.
 */
export const exitAfterCleanup = async (options: {
  readonly exitCode: 0 | 1;
  readonly steps: readonly CleanupStep[];
  readonly armBackstop: () => void;
  readonly exit: (code: 0 | 1) => void;
  readonly log: NativeLog;
  readonly attributes?: LogAttributes;
  readonly flushTimeoutMs?: number;
}): Promise<void> => {
  options.armBackstop();
  const timeoutMs = options.flushTimeoutMs ?? NATIVE_EXIT_FLUSH_TIMEOUT_MS;
  let exitCode = options.exitCode;
  for (const step of options.steps) {
    if (step.flush) {
      const outcome = await settleWithin(step.run, timeoutMs);
      if (outcome !== "done")
        options.log(
          "WARN",
          "Native exit flush did not finish; exiting without it",
          {
            ...options.attributes,
            step: step.name,
            outcome,
            timeoutMs,
          },
        );
      continue;
    }
    try {
      await step.run();
    } catch (error) {
      exitCode = 1;
      options.log("ERROR", "Native process cleanup failed", {
        ...options.attributes,
        step: step.name,
        ...failureAttributes(error),
      });
    }
  }
  options.exit(exitCode);
};
