import { CancelledFailure, Context } from "@temporalio/activity";
import {
  MockActivityEnvironment,
  TestWorkflowEnvironment,
} from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import {
  loadNativeDispatch,
  nativeJob,
  prepareNativeJob,
} from "@tx-agent-kit/application";
import { createTenantScenario } from "@tx-agent-kit/application/testing";
import { nativeEventId, run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { testSentry } from "@tx-agent-kit/testing";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { activities } from "./activities";
import { taskQueue, temporalWorkflowId } from "./config";
import { dispatchNative } from "./dispatch";
import { registrations } from "./registry";

const config = { prefix: "native-activity" };
const sentry = testSentry();
const testEnv = {
  ...env,
  TEMPORAL_ENABLED: "true",
  SENTRY_DSN: sentry.dsn,
};
let temporal: TestWorkflowEnvironment;

// It skips the waiting time between retries.
beforeAll(async () => {
  temporal = await TestWorkflowEnvironment.createTimeSkipping();
});
afterAll(() => temporal.teardown());
afterEach(() => {
  delete registrations.rendering.broken;
  delete registrations.rendering.film;
});

/** A job that is ready for this worker, in an organization with ten credits. */
const readyJob = async (
  kind: string,
  price:
    | { credits: number }
    | {
        billing: {
          mode: "metered";
          budgetCredits: number;
          pricingPolicyId: string;
        };
      },
) => {
  const { organization } = await run(
    createTenantScenario(testEnv, {
      email: `${crypto.randomUUID()}@example.test`,
      credits: 10,
    }),
  );
  const tenantId = organization.id;
  const { id } = await run(
    nativeJob(testEnv, tenantId, (jobs) =>
      jobs.request({
        id: `${kind}-job`,
        target: "rendering",
        kind,
        input: {},
        deadlineAt: Date.now() + 60_000,
        ...price,
      }),
    ),
  );
  await run(prepareNativeJob(testEnv, tenantId, id));
  return {
    stored: () => run(nativeJob(testEnv, tenantId, (jobs) => jobs.get(id))),
    workflowId: temporalWorkflowId(config, tenantId, id),
    message: {
      tenantId,
      databaseId: testEnv.DEFAULT_SHARD,
      eventId: nativeEventId("requested", tenantId, id),
    },
  };
};

it("reports a failed job once, after its last retry", async () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response());
  let attempts = 0;
  registrations.rendering.broken = async () => {
    attempts++;
    throw new Error("Could not render the video of person@example.test");
  };
  const { message, stored, workflowId } = await readyJob("broken", {
    credits: 2,
  });

  const worker = await Worker.create({
    connection: temporal.nativeConnection,
    taskQueue: taskQueue(config, "rendering"),
    workflowsPath: fileURLToPath(new URL("./workflows.ts", import.meta.url)),
    activities: activities(testEnv, "rendering"),
  });
  await dispatchNative(
    temporal.client,
    config,
    message,
    await run(loadNativeDispatch(testEnv, message)),
  );
  const workflow = temporal.client.workflow.getHandle(workflowId);
  await worker.runUntil(expect(workflow.result()).rejects.toThrow());

  expect(attempts).toBe(3);
  expect(await stored()).toMatchObject({ status: "failed" });
  expect(sentry.alerts(fetch.mock.calls)).toMatchObject([
    {
      title: "A native job failed after its last retry",
      tags: { target: "rendering", kind: "broken", jobId: "broken-job" },
    },
  ]);
  expect(JSON.stringify(fetch.mock.calls)).not.toContain("person@");
  const history = JSON.stringify(await workflow.fetchHistory());
  expect(history).toContain("Could not render the video of [EMAIL]");
  expect(history).not.toContain("person@");
});

it("tells Temporal of a cancellation in Temporal's own words", async () => {
  const environment = new MockActivityEnvironment();
  registrations.rendering.film = () => {
    environment.cancel();
    return Context.current().cancelled;
  };
  const { message } = await readyJob("film", { credits: 2 });
  const { executeNative } = activities(testEnv, "rendering");

  await expect(environment.run(executeNative, message)).rejects.toBeInstanceOf(CancelledFailure);
});

it("warns when a call that may have cost money could not be marked as uncertain", async () => {
  const { message } = await readyJob("film", {
    billing: { mode: "metered", budgetCredits: 5, pricingPolicyId: "standard-v1" },
  });
  registrations.rendering.film = ({ paid }) =>
    paid({
      actionId: "scene",
      operation: "render",
      maxCredits: 5,
      execute: async () => {
        await testEnv.CONTROL_DB.prepare(
          "UPDATE tenant_locations SET state = 'moving' WHERE tenant_id = ?",
        )
          .bind(message.tenantId)
          .run();
        throw new Error("The answer was lost");
      },
    });
  const warnings = vi.spyOn(console, "warn").mockReturnValue(undefined);
  const { executeNative } = activities({ ...testEnv, ENVIRONMENT: "staging" }, "rendering");

  await expect(new MockActivityEnvironment().run(executeNative, message)).rejects.toThrow(
    "The answer was lost",
  );
  expect(warnings.mock.calls.map(([line]) => JSON.parse(line))).toMatchObject([
    {
      message: "A paid call was not marked as uncertain",
      attributes: { jobId: "film-job", tenantId: message.tenantId, actionId: "scene" },
      error: expect.stringContaining("Tenant placement is missing or inactive"),
    },
  ]);
});

it("keeps waiting for an approval when the answer to its pause was lost", async () => {
  registrations.rendering.film = ({ paid }) =>
    paid({
      actionId: "scene",
      operation: "render",
      maxCredits: 5,
      execute: () => Promise.reject(new Error("Nobody approved this yet")),
    }).finally(() => Promise.reject(new Error("Connection lost")));
  const { message, stored } = await readyJob("film", {
    billing: {
      mode: "metered",
      budgetCredits: 1,
      pricingPolicyId: "standard-v1",
    },
  });
  const { executeNative } = activities(testEnv, "rendering");
  const attempt = () =>
    new MockActivityEnvironment().run(executeNative, message);

  await expect(attempt()).rejects.toThrow("Connection lost");
  expect(await stored()).toMatchObject({ status: "awaiting_approval" });

  expect(await attempt()).toEqual({ status: "paused" });
});
