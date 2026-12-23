import {
  WorkflowExecutionAlreadyStartedError,
  WorkflowNotFoundError,
  type Client,
} from "@temporalio/client";
import {
  WorkflowIdConflictPolicy,
  WorkflowIdReusePolicy,
} from "@temporalio/common";
import type {
  NativeDispatch,
  deliverTemporalEvents,
} from "@tx-agent-kit/application";
import type { NativeMessage, NativeTarget } from "@tx-agent-kit/runtime";
import { taskQueue, temporalWorkflowId, type TemporalConfig } from "./config";
import { registeredHandler } from "./registry";

/** Acts on one job event: starts, resumes or cancels the job's workflow. */
export type Dispatch = Parameters<typeof deliverTemporalEvents>[2];

const workflowTypes = {
  rendering: "renderingWorkflow",
  "agent-runtime": "agentRuntimeWorkflow",
} satisfies Record<NativeTarget, string>;

export const dispatchNative = (
  client: Client,
  config: Pick<TemporalConfig, "prefix">,
  message: NativeMessage,
  dispatch: NativeDispatch,
) =>
  client.connection.withDeadline(Date.now() + 20_000, () =>
    dispatchWithinDeadline(client, config, message, dispatch),
  );

async function dispatchWithinDeadline(
  client: Client,
  config: Pick<TemporalConfig, "prefix">,
  message: NativeMessage,
  { job, event }: NativeDispatch,
) {
  const queue = taskQueue(config, job.target);
  const workflowType = workflowTypes[job.target];
  const workflowId = temporalWorkflowId(config, message.tenantId, job.id);
  const workflow = client.workflow.getHandle(workflowId);
  const assertOurs = async () => {
    const existing = await workflow.describe();
    if (existing.type !== workflowType || existing.taskQueue !== queue)
      throw new Error(
        `Workflow ${workflowId} is a ${existing.type} on ${existing.taskQueue}, not a ${workflowType} on ${queue}`,
      );
  };

  if (event.type === "native.cancelled") {
    try {
      await workflow.cancel();
    } catch (error) {
      if (!(error instanceof WorkflowNotFoundError)) throw error;
    }
    return;
  }

  if (event.type !== "native.requested" && event.type !== "native.resumed")
    throw new Error(`Unsupported native event ${event.type}`);
  // The maintenance sweep ends a job that is past its deadline, and settles its credits.
  if (job.status !== "ready" || job.deadlineAt <= Date.now()) return;

  if (event.type === "native.resumed") {
    await assertOurs();
    await workflow.signal(
      "budget-approved",
      event.id,
      event.traceContext ?? undefined,
    );
    return;
  }
  if (!registeredHandler(job.target, job.kind))
    throw new Error("Register this job kind for its target before dispatch");
  try {
    await client.workflow.start(workflowType, {
      taskQueue: queue,
      workflowId,
      args: [{ message, job }],
      workflowExecutionTimeout: Math.max(1000, job.deadlineAt - Date.now()),
      workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
      workflowIdConflictPolicy: WorkflowIdConflictPolicy.FAIL,
    });
  } catch (error) {
    if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    // An earlier try started it and lost the answer.
    await assertOurs();
  }
}
