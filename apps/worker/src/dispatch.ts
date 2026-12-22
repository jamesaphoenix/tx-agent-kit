import { recordWorktreeExecution, type ExecutionOwner } from "./worktree-executions";
import {
  Client,
  WorkflowExecutionAlreadyStartedError,
} from "@temporalio/client";
import {
  WorkflowIdReusePolicy,
  WorkflowIdConflictPolicy,
} from "@temporalio/common";
import type { NativeDispatch } from "@tx-agent-kit/application";
import type { NativeMessage } from "@tx-agent-kit/runtime";
import { taskQueue, temporalWorkflowId, type NativeConfig } from "./config";
import { nativeApi } from "./data";
import { registeredHandler } from "./registry";
/** What dispatch reads: queue naming, the API for wakeups and local execution ownership. */
export type DispatchConfig = ExecutionOwner &
  Pick<NativeConfig, "apiUrl" | "worktreeId">;
export const dispatchNative = (
  client: Client,
  config: DispatchConfig,
  message: NativeMessage,
  dispatch: NativeDispatch,
) =>
  client.connection.withDeadline(Date.now() + 20000, () =>
    dispatchWithinDeadline(client, config, message, dispatch),
  );
async function dispatchWithinDeadline(
  client: Client,
  config: DispatchConfig,
  message: NativeMessage,
  dispatch: NativeDispatch,
) {
  const { job, event } = dispatch;
  const id = temporalWorkflowId(config, message.tenantId, job.id);
  if (event.type === "native.completed") {
    await nativeApi(config, "wake", message);
    return;
  }
  if (event.type === "native.cancelled") {
    try {
      await client.workflow.getHandle(id).cancel();
    } catch (error) {
      if (!(error instanceof Error && error.name === "WorkflowNotFoundError")) {
        throw error;
      }
    }
    return;
  }
  if (event.type === "native.resumed") {
    if (job.status !== "ready" || job.deadlineAt <= Date.now()) return;
    const handle = client.workflow.getHandle(id);
    const existing = await handle.describe();
    const expected =
      job.target === "rendering" ? "renderingWorkflow" : "agentRuntimeWorkflow";
    if (
      existing.type !== expected ||
      existing.taskQueue !== taskQueue(config, job.target)
    )
      throw new Error("Temporal execution identity mismatch");
    await handle.signal(
      "budget-approved",
      event.id,
      event.traceContext ?? undefined,
    );
    return;
  }
  if (event.type !== "native.requested")
    throw new Error("Unsupported native event");
  if (job.status !== "ready") return;
  if (job.deadlineAt <= Date.now()) return; // Maintenance sweep owns deadline expiration and credit settlement.
  if (!registeredHandler(job.target, job.kind))
    throw new Error("Register this job kind for its target before dispatch");
  const workflowType =
    job.target === "rendering" ? "renderingWorkflow" : "agentRuntimeWorkflow";
  try {
    await recordWorktreeExecution(config, id, job.target);
    await client.workflow.start(workflowType, {
      taskQueue: taskQueue(config, job.target),
      workflowId: id,
      args: [{ message, job }],
      workflowExecutionTimeout: Math.max(1000, job.deadlineAt - Date.now()),
      workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
      workflowIdConflictPolicy: WorkflowIdConflictPolicy.FAIL,
    });
  } catch (error) {
    if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    // The deterministic identity is tenant scoped; additionally verify the recorded workflow type and queue.
    const existing = await client.workflow.getHandle(id).describe();
    if (
      existing.type !== workflowType ||
      existing.taskQueue !== taskQueue(config, job.target)
    )
      throw new Error("Temporal execution identity mismatch");
  }
}
