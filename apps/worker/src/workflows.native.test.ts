import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Activities } from "./activities";
import { dispatchNative } from "./dispatch";

let temporal: TestWorkflowEnvironment;
beforeAll(async () => {
  temporal = await TestWorkflowEnvironment.createLocal();
});
afterAll(() => temporal.teardown());

const message = { tenantId: "tenant", databaseId: "shard-0", eventId: "event" };

/** A worker for one test, with activities that answer without a database. */
const startQueue = async (
  executeNative: () => Awaited<ReturnType<Activities["executeNative"]>>,
) => {
  const taskQueue = crypto.randomUUID();
  const completions: string[] = [];
  const worker = await Worker.create({
    connection: temporal.nativeConnection,
    taskQueue,
    workflowsPath: fileURLToPath(new URL("./workflows.ts", import.meta.url)),
    activities: {
      executeNative: async () => executeNative(),
      completeNative: async (_message: object, status: string) => {
        completions.push(status);
      },
    },
  });
  const start = (deadlineInMs: number) =>
    temporal.client.workflow.start("renderingWorkflow", {
      workflowId: crypto.randomUUID(),
      taskQueue,
      args: [
        {
          message,
          job: { target: "rendering", deadlineAt: Date.now() + deadlineInMs },
        },
      ],
    });
  return { worker, start, completions };
};

const config = { prefix: "test" };
/** The event of a job that waits for its worker. */
const requested = (id: string) =>
  ({
    job: {
      id,
      tenantId: "tenant",
      target: "rendering",
      kind: "smoke",
      input: {},
      status: "ready",
      billingMode: "fixed",
      pricingPolicyId: null,
      checkpoint: null,
      credits: 1,
      deadlineAt: Date.now() + 60_000,
      result: null,
      createdAt: Date.now(),
      completedAt: null,
    },
    event: { id: "event", type: "native.requested", traceContext: null },
    databaseId: "shard-0",
  }) as const;

it("takes a repeated start for the same execution, because the first answer can get lost", async () => {
  await dispatchNative(temporal.client, config, message, requested("job"));
  const workflow = temporal.client.workflow.getHandle("test:native:tenant:job");
  const first = await workflow.describe();
  await dispatchNative(temporal.client, config, message, requested("job"));
  expect(await workflow.describe()).toMatchObject({
    type: "renderingWorkflow",
    runId: first.runId,
  });
  await workflow.terminate("Test cleanup");
});

it("says which workflow already has the ID of a job", async () => {
  const other = await temporal.client.workflow.start("agentRuntimeWorkflow", {
    workflowId: "test:native:tenant:taken",
    taskQueue: "other",
  });
  await expect(
    dispatchNative(temporal.client, config, message, requested("taken")),
  ).rejects.toThrow(
    "Workflow test:native:tenant:taken is a agentRuntimeWorkflow on other, not a renderingWorkflow on test-rendering",
  );
  await other.terminate("Test cleanup");
});

it("does not take an event that it does not know, also when the job has ended", async () => {
  const { job, databaseId } = requested("job");
  await expect(
    dispatchNative(temporal.client, config, message, {
      job: { ...job, status: "succeeded" },
      event: { id: "event", type: "native.renamed", traceContext: null },
      databaseId,
    }),
  ).rejects.toThrow("Unsupported native event native.renamed");
});

it("ends a paused activity, and starts it once more however often an approval arrives", async () => {
  let attempts = 0;
  const { worker, start, completions } = await startQueue(() =>
    ++attempts === 1
      ? { status: "paused" }
      : { status: "complete", result: { ok: true } },
  );
  await worker.runUntil(async () => {
    const workflow = await start(60_000);
    await vi.waitFor(() => expect(attempts).toBe(1), { timeout: 10_000 });
    await workflow.signal("budget-approved", "request:0");
    await workflow.signal("budget-approved", "request:0");
    expect(await workflow.result()).toEqual({ ok: true });
  });
  expect(attempts).toBe(2);
  expect(completions).toEqual(["succeeded"]);
});

it("does not extend the original deadline while awaiting approval", async () => {
  const { worker, start, completions } = await startQueue(() => ({
    status: "paused",
  }));
  await worker.runUntil(async () => {
    const workflow = await start(1000);
    await expect(workflow.result()).rejects.toThrow();
  });
  expect(completions).toEqual(["failed"]);
});
