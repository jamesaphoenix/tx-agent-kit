import type { TraceCarrier, JsonObject } from "@tx-agent-kit/runtime";
import {
  CancellationScope,
  defineSignal,
  setHandler,
  condition,
  proxyActivities,
  isCancellation,
  ApplicationFailure,
} from "@temporalio/workflow";
import type { NativeMessage } from "@tx-agent-kit/runtime";
import type { NativeJobRow } from "@tx-agent-kit/application/api";
import type { Activities } from "./activities";
export const budgetApproved =
  defineSignal<[string, TraceCarrier?]>("budget-approved");
interface Input {
  message: NativeMessage;
  job: NativeJobRow;
}
async function execute(input: Input, target: "rendering" | "agent-runtime") {
  if (input.job.target !== target)
    throw ApplicationFailure.nonRetryable("Wrong worker target");
  const jobs = proxyActivities<Activities>({
    startToCloseTimeout: Math.max(1000, input.job.deadlineAt - Date.now()),
    heartbeatTimeout: "30 seconds",
    retry: { maximumAttempts: 3 },
  });
  const completion = proxyActivities<Activities>({
    startToCloseTimeout: "30 seconds",
    retry: { maximumAttempts: 10 },
  });
  let result: JsonObject = {};
  const approvals = new Set<string>();
  let approvalTrace: TraceCarrier | undefined;
  setHandler(budgetApproved, (id, carrier) => {
    if (!approvals.has(id)) {
      approvals.add(id);
      approvalTrace = carrier;
    }
  });
  try {
    for (;;) {
      const revision = approvals.size;
      const outcome = await jobs.executeNative(input.message, approvalTrace);
      if (outcome.status === "complete") {
        result = outcome.result;
        break;
      }
      if (
        !(await condition(
          () => approvals.size > revision,
          Math.max(0, input.job.deadlineAt - Date.now()),
        ))
      )
        throw ApplicationFailure.nonRetryable(
          "Original native job deadline reached",
        );
    }
  } catch (error) {
    await CancellationScope.nonCancellable(() =>
      completion.completeNative(input.message, "failed", {
        error: isCancellation(error)
          ? "Native execution cancelled"
          : "Native execution failed",
      }),
    );
    throw error;
  }
  await completion.completeNative(input.message, "succeeded", result);
  return result;
}
export const renderingWorkflow = (input: Input) => execute(input, "rendering");
export const agentRuntimeWorkflow = (input: Input) =>
  execute(input, "agent-runtime");
export async function nativeSmokeWorkflow() {
  return proxyActivities<Activities>({
    startToCloseTimeout: "10 seconds",
    retry: { maximumAttempts: 1 },
  }).smokeNative();
}
