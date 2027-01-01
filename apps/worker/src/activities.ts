import { Context } from "@temporalio/activity";
import { TemporalFailure } from "@temporalio/common";
import {
  executeNativeMeter,
  loadNativeDispatch,
  nativeJob,
  type NativeMeterCommand,
} from "@tx-agent-kit/application";
import {
  continueTrace,
  observe,
  observedCallback,
  run,
  safeError,
  writeLog,
  type AppEnv,
  type DomainError,
  type JsonObject,
  type NativeMessage,
  type NativeTarget,
  type TraceCarrier,
} from "@tx-agent-kit/runtime";
import { Cause, Effect } from "effect";
import { BudgetPaused, paidActions } from "./metered";
import { registeredHandler } from "./registry";
import {
  linkNativeSpan,
  nativeActivityOutcome,
  nativeTrace,
} from "./telemetry";

/**
 * Temporal saves what an activity throws, so it gets a copy without the data that an error quotes.
 * Its own errors, such as a cancellation, have to reach it as they are.
 */
const forHistory = <Thrown>(thrown: Thrown) =>
  thrown instanceof TemporalFailure ||
  (thrown instanceof Error && thrown.name === "AbortError")
    ? thrown
    : safeError(thrown);

const runStep = <A>(
  env: AppEnv,
  name: string,
  program: Effect.Effect<A, DomainError>,
) => run(observe(program, name, env, nativeTrace()));

const runActivity = async <A>(
  env: AppEnv,
  target: NativeTarget,
  name: string,
  action: () => Promise<A>,
) => {
  try {
    return await observedCallback(
      `native.${name}.${target}`,
      env,
      nativeTrace(),
      action,
    );
  } catch (error) {
    throw forHistory(error);
  }
};

const loadDispatch = (env: AppEnv, message: NativeMessage) =>
  runStep(env, "native.load", loadNativeDispatch(env, message));

async function runNativeExecution(
  env: AppEnv,
  target: NativeTarget,
  message: NativeMessage,
  approvalTrace?: TraceCarrier,
) {
  linkNativeSpan(approvalTrace);
  const { job } = await loadDispatch(env, message);
  // An earlier try paused the job, but its answer got lost.
  if (job.status === "awaiting_approval") {
    nativeActivityOutcome("awaiting_approval");
    return { status: "paused" as const };
  }
  if (
    job.target !== target ||
    job.status !== "ready" ||
    job.deadlineAt <= Date.now()
  )
    throw new Error("Native job is no longer runnable for this worker");
  const handler = registeredHandler(target, job.kind);
  if (!handler) throw new Error("Unregistered native job kind");
  const meter = (command: NativeMeterCommand) =>
    runStep(env, "native.meter", executeNativeMeter(env, message, command));
  const context = Context.current();
  const timer = setInterval(() => context.heartbeat(), 10000);
  let checkpoint = job.checkpoint ?? {};
  try {
    const result = await handler({
      checkpoint,
      saveCheckpoint: async (value) => {
        await meter({ action: "checkpoint", checkpoint: value });
        checkpoint = value;
      },
      paid: paidActions(
        meter,
        () => checkpoint,
        (actionId, error) =>
          writeLog(
            env,
            continueTrace(
              Effect.logWarning(
                "A paid call was not marked as uncertain",
                Cause.fail(error),
              ).pipe(Effect.annotateLogs({ jobId: job.id, tenantId: job.tenantId, actionId })),
              nativeTrace(),
            ),
          ),
      ),
      job: { id: job.id, tenantId: job.tenantId, deadlineAt: job.deadlineAt },
      input: job.input,
      signal: context.cancellationSignal,
      heartbeat: (details) => context.heartbeat(details),
    });
    nativeActivityOutcome("succeeded");
    return { status: "complete" as const, result };
  } catch (error) {
    if (error instanceof BudgetPaused) {
      nativeActivityOutcome("awaiting_approval");
      return { status: "paused" as const };
    }
    nativeActivityOutcome("failed");
    throw error;
  } finally {
    clearInterval(timer);
  }
}

/** Records the result. That adds an event to the outbox, for the worker to settle the credits. */
async function recordNativeCompletion(
  env: AppEnv,
  target: NativeTarget,
  completion: {
    readonly message: NativeMessage;
    readonly status: "succeeded" | "failed";
    readonly result: JsonObject;
  },
) {
  const { message, status, result } = completion;
  const { id } = (await loadDispatch(env, message)).job;
  return runStep(
    env,
    "native.complete",
    nativeJob(env, message.tenantId, (jobs) =>
      jobs.complete(id, status, result),
    ).pipe(
      Effect.tap((job) =>
        // The workflow only sends "failed" after the last retry. A cancelled job stays cancelled.
        // Why it failed is in the log of each try.
        job.status === "failed"
          ? Effect.logError("A native job failed after its last retry").pipe(
              Effect.annotateLogs({
                target,
                // Callers can ask for any kind, so only name the ones this worker knows.
                kind: registeredHandler(target, job.kind) ? job.kind : "unknown",
                jobId: id,
                tenantId: message.tenantId,
              }),
            )
          : Effect.void,
      ),
    ),
  );
}

export function activities(env: AppEnv, target: NativeTarget) {
  return {
    executeNative: (message: NativeMessage, approvalTrace?: TraceCarrier) =>
      runActivity(env, target, "execute", () =>
        runNativeExecution(env, target, message, approvalTrace),
      ),
    completeNative: (
      message: NativeMessage,
      status: "succeeded" | "failed",
      result: JsonObject,
    ) =>
      runActivity(env, target, "complete", () =>
        recordNativeCompletion(env, target, { message, status, result }),
      ),
  };
}
export type Activities = ReturnType<typeof activities>;
