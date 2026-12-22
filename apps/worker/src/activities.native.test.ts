import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import {
  loadNativeDispatch,
  nativeJob,
  prepareNativeJob,
} from "@tx-agent-kit/application";
import { createTenantScenario } from "@tx-agent-kit/application/testing";
import { nativeEventId, run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { TEST_SENTRY_DSN, sentryReports } from "@tx-agent-kit/testing";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { activities } from "./activities";
import { taskQueue, temporalWorkflowId } from "./config";
import { dispatchNative } from "./dispatch";
import { registrations } from "./registry";

const config = { prefix: "native-activity" };
const testEnv = {
  ...env,
  TEMPORAL_ENABLED: "true",
  SENTRY_DSN: TEST_SENTRY_DSN,
};
let temporal: TestWorkflowEnvironment;

// It skips the waiting time between retries.
beforeAll(async () => {
  temporal = await TestWorkflowEnvironment.createTimeSkipping();
});
afterAll(() => temporal.teardown());
afterEach(() => {
  delete registrations.rendering.broken;
  vi.restoreAllMocks();
});

it("reports a failed job once, after its last retry", async () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response());
  let attempts = 0;
  registrations.rendering.broken = async () => {
    attempts++;
    throw new Error("Could not render the video of person@example.test");
  };
  const { organization } = await run(
    createTenantScenario(testEnv, {
      email: `${crypto.randomUUID()}@example.test`,
      credits: 10,
    }),
  );
  const tenantId = organization.id;
  const job = await run(
    nativeJob(testEnv, tenantId, (jobs) =>
      jobs.request({
        id: "broken-job",
        target: "rendering",
        kind: "broken",
        input: {},
        credits: 2,
        deadlineAt: Date.now() + 60_000,
      }),
    ),
  );
  await run(prepareNativeJob(testEnv, tenantId, job.id));

  const worker = await Worker.create({
    connection: temporal.nativeConnection,
    taskQueue: taskQueue(config, "rendering"),
    workflowsPath: fileURLToPath(new URL("./workflows.ts", import.meta.url)),
    activities: activities(testEnv, "rendering"),
  });
  const message = {
    tenantId,
    databaseId: testEnv.DEFAULT_SHARD,
    eventId: nativeEventId("requested", tenantId, job.id),
  };
  await dispatchNative(
    temporal.client,
    config,
    message,
    await run(loadNativeDispatch(testEnv, message)),
  );
  await worker.runUntil(
    expect(
      temporal.client.workflow
        .getHandle(temporalWorkflowId(config, tenantId, job.id))
        .result(),
    ).rejects.toThrow(),
  );

  expect(attempts).toBe(3);
  expect(
    await run(nativeJob(testEnv, tenantId, (jobs) => jobs.get(job.id))),
  ).toMatchObject({ status: "failed" });
  expect(sentryReports(fetch.mock.calls)).toEqual([
    {
      type: "NativeJobFailed",
      value: "A native job failed after its last retry",
      environment: "local",
      tags: { target: "rendering", kind: "broken" },
    },
  ]);
  expect(JSON.stringify(fetch.mock.calls)).not.toContain("person@");
});
