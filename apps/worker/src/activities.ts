import {
  linkNativeSpan,
  observeNative,
  nativeActivityOutcome,
} from "./telemetry";
import type { TraceCarrier, JsonObject } from "@tx-agent-kit/runtime";
import { Context } from "@temporalio/activity";
import type { NativeMessage } from "@tx-agent-kit/runtime";
import { loadDispatch, completeJob, meterJob } from "./data";
import { BudgetPaused, paidActions } from "./metered";
import { registeredHandler } from "./registry";
import type { NativeConfig } from "./config";
import { reportFailure } from "./sentry";
export function activities(
  config: NativeConfig,
  target: "rendering" | "agent-runtime",
) {
  const implementation = {
    async executeNative(message: NativeMessage, approvalTrace?: TraceCarrier) {
      linkNativeSpan(approvalTrace);
      const { job } = await loadDispatch(config, message);
      if (
        job.target !== target ||
        job.status !== "ready" ||
        job.deadlineAt <= Date.now()
      )
        throw new Error("Native job is no longer runnable for this worker");
      const handler = registeredHandler(target, job.kind);
      if (!handler) throw new Error("Unregistered native job kind");
      const context = Context.current();
      const timer = setInterval(() => context.heartbeat(), 10000);
      let checkpoint = job.checkpoint ?? {};
      try {
        const result = await handler({
          checkpoint,
          saveCheckpoint: async (value) => {
            await meterJob(config, message, {
              action: "checkpoint",
              checkpoint: value,
            });
            checkpoint = value;
          },
          paid: paidActions(
            (command) => meterJob(config, message, command),
            () => checkpoint,
          ),
          job: {
            id: job.id,
            tenantId: job.tenantId,
            deadlineAt: job.deadlineAt,
          },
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
    },
    async completeNative(
      message: NativeMessage,
      status: "succeeded" | "failed",
      result: JsonObject,
    ) {
      const job = await completeJob(config, message, status, result);
      // The workflow only sends "failed" after the last retry. A cancelled job stays cancelled.
      if (job.status === "failed")
        await reportFailure(config, {
          errorType: "NativeJobFailed",
          message: "A native job failed after its last retry",
          // Callers can ask for any kind, so only name the ones this worker knows.
          tags: {
            target,
            kind: registeredHandler(target, job.kind) ? job.kind : "unknown",
          },
        });
      return job;
    },
    async smokeNative() {
      return { ok: true, target };
    },
  };
  return {
    executeNative: (...args: Parameters<typeof implementation.executeNative>) =>
      observeNative(`native.execute.${target}`, () =>
        implementation.executeNative(...args),
      ),
    completeNative: (
      ...args: Parameters<typeof implementation.completeNative>
    ) =>
      observeNative(`native.complete.${target}`, () =>
        implementation.completeNative(...args),
      ),
    smokeNative: () =>
      observeNative(`native.smoke.${target}`, () =>
        implementation.smokeNative(),
      ),
  };
}
export type Activities = ReturnType<typeof activities>;
