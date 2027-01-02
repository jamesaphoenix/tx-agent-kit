// Runs the whole worker against a real Temporal server and Postgres.
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { createTenantScenario } from "@tx-agent-kit/application/testing";
import { run } from "@tx-agent-kit/runtime";
import {
  databaseVariables,
  env,
  startProcess,
} from "@tx-agent-kit/runtime/testing";
import { once } from "node:events";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const startWorker = (variables: Readonly<Record<string, string>>) =>
  startProcess(new URL("./index.ts", import.meta.url), variables);

let temporal: TestWorkflowEnvironment;
let worker: ReturnType<typeof startWorker>;

const variables = () => ({
  ...databaseVariables,
  TEMPORAL_ENABLED: "true",
  TEMPORAL_ADDRESS: temporal.address,
  TEMPORAL_NAMESPACE: temporal.client.options.namespace,
});

beforeAll(async () => {
  temporal = await TestWorkflowEnvironment.createLocal();
  worker = startWorker(variables());
});

afterAll(async () => {
  expect(await worker.stop()).toBe(0);
  await temporal.teardown();
});

/** An organization with 100 credits, seen through the operations that its administrator uses. */
const organizationWithCredits = async () => {
  const { app, actor, organization } = await run(
    createTenantScenario(
      { ...env, TEMPORAL_ENABLED: "true" },
      { email: `${crypto.randomUUID()}@example.test`, credits: 100 },
    ),
  );
  const tenantId = organization.id;
  const id = crypto.randomUUID();
  return {
    request: (
      job:
        | { target: "rendering"; kind: string; credits: number }
        | {
            target: "agent-runtime";
            kind: string;
            input?: { milliseconds: number };
            billing: {
              mode: "metered";
              budgetCredits: number;
              pricingPolicyId: string;
            };
          },
    ) =>
      run(
        app.execute(
          "requestNativeJob",
          { tenantId, id, input: {}, deadlineAt: Date.now() + 60_000, ...job },
          actor,
        ),
      ),
    budget: () => run(app.execute("nativeBudget", { tenantId, id }, actor)),
    approve: (requestId: string, expectedRevision: number, credits: number) =>
      run(
        app.execute(
          "approveNativeBudget",
          {
            tenantId,
            id,
            requestId,
            expectedRevision,
            newBudgetCredits: credits,
          },
          actor,
        ),
      ),
    cancel: () => run(app.execute("cancelNativeJob", { tenantId, id }, actor)),
    /** Waits until the job has this status and the organization this many credits. */
    reaches: (status: string, balance: number) =>
      vi.waitFor(
        async () => {
          const job = await run(
            app.execute("getNativeJob", { tenantId, id }, actor),
          );
          const account = await run(
            app.execute("getCreditAccount", { tenantId }, actor),
          );
          expect([job.status, account.balance]).toEqual([status, balance]);
          return job;
        },
        { timeout: 30_000, interval: 100 },
      ),
  };
};

const metered = {
  target: "agent-runtime",
  kind: "metered-smoke",
  billing: {
    mode: "metered",
    budgetCredits: 12,
    pricingPolicyId: "standard-v1",
  },
} as const;

it("runs a requested job, and takes its credits once", async () => {
  const organization = await organizationWithCredits();
  await organization.request({
    target: "rendering",
    kind: "smoke",
    credits: 3,
  });
  const job = await organization.reaches("succeeded", 97);
  expect(job.result).toEqual({ ok: true, target: "rendering" });
});

it("pauses a metered job at its budget, and finishes it once more is approved", async () => {
  const organization = await organizationWithCredits();
  await organization.request(metered);
  // Its first step cost 6 of the 12 credits, and the next one may cost up to 10.
  await organization.reaches("awaiting_approval", 88);
  const { budget, requests } = await organization.budget();
  await organization.approve(requests[0]?.id ?? "", budget.revision, 30);
  const job = await organization.reaches("succeeded", 82);
  expect(job.result).toMatchObject({
    results: [{ index: 0 }, { index: 1 }, { index: 2 }],
  });
});

it("ends the workflow of a job that is cancelled, and gives back what it did not use", async () => {
  const organization = await organizationWithCredits();
  await organization.request(metered);
  await organization.reaches("awaiting_approval", 88);
  await organization.cancel();
  await organization.reaches("cancelled", 94);
  await vi.waitFor(async () => {
    const running = temporal.client.workflow.list({
      query: "ExecutionStatus = 'Running'",
    });
    for await (const workflow of running)
      expect.fail(`${workflow.workflowId} still runs`);
  });
});

it("finishes the paid calls of a running job when a deployment stops the worker", async () => {
  const organization = await organizationWithCredits();
  await organization.request({
    ...metered,
    input: { milliseconds: 1000 },
    billing: { ...metered.billing, budgetCredits: 30 },
  });
  await vi.waitFor(
    async () => expect((await organization.budget()).actions).toHaveLength(1),
    { timeout: 30_000, interval: 100 },
  );
  expect(await worker.stop()).toBe(0);
  worker = startWorker(variables());
  await organization.reaches("succeeded", 82);
});

it("tells Sentry and ends with an error when it cannot run its Temporal workers", async () => {
  const reports: string[] = [];
  const sentry = createServer((request, response) => {
    void text(request).then((body) => {
      reports.push(body);
      response.end("{}");
    });
  }).listen(0, "127.0.0.1");
  await once(sentry, "listening");
  const address = sentry.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  try {
    const broken = startWorker({
      ...variables(),
      SENTRY_DSN: `http://key@127.0.0.1:${address.port}/1`,
      // Temporal keeps names like this for itself.
      TEMPORAL_QUEUE_PREFIX: "__temporal_",
    });
    expect(await broken.exitCode).toBe(1);
    expect(broken.output()).toContain("The worker process stopped with an error");
    expect(reports).toHaveLength(1);
    expect(reports[0]).toContain("The worker process stopped with an error");
    expect(reports[0]).toContain("Cannot use task queue name");
  } finally {
    sentry.close();
  }
});
