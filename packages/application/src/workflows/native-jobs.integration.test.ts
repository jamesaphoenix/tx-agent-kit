import { beforeEach, expect, it, vi } from "vitest";
import { Effect } from "effect";
import { Credits } from "@domains/credits";
import { Outbox } from "@domains/outbox";
import { NativeJobs } from "@domains/native-jobs";
import { env } from "@tx-agent-kit/runtime/testing";
import { TEST_SENTRY_DSN, sentryReports } from "@tx-agent-kit/testing";
import { nativeEventId, nativeResumeEventId, run } from "@tx-agent-kit/runtime";
import { createApplication } from "../application";
import { inTenant, resolveTenant } from "../platform/context";
import {
  expiredReservations,
  pruneTransientRecords,
  releaseExpiredReservation,
} from "./maintenance-jobs";
import {
  drainNativeCreatedEvents,
  prepareNativeJob,
  settleNativeJob,
  sweepOverdueNativeJobs,
  loadNativeDispatch,
  acceptNativeDelivery,
} from "./native-jobs";
let tenantId: string, otherTenant: string;
let actor: { userId: string; headers: Headers };
const testEnv = {
  ...env,
  TEMPORAL_ENABLED: "true",
  NATIVE_BRIDGE_SECRET: "test-native-bridge-secret-at-least-32-characters",
};
let app: ReturnType<typeof createApplication>;
const service = <A>(
  action: (
    s: typeof NativeJobs.Service,
  ) => Effect.Effect<A, import("@tx-agent-kit/runtime").DomainError>,
  tenant = tenantId,
) => inTenant(testEnv, tenant, NativeJobs.use(action), NativeJobs.Live);
const credit = <A>(
  action: (
    s: typeof Credits.Service,
  ) => Effect.Effect<A, import("@tx-agent-kit/runtime").DomainError>,
) => inTenant(testEnv, tenantId, Credits.use(action), Credits.Live);
const input = () => ({
  id: crypto.randomUUID(),
  target: "rendering" as const,
  kind: "smoke",
  input: { hello: "world", nested: { b: 2, a: 1 } },
  credits: 3,
  deadlineAt: Date.now() + 60000,
});
beforeEach(async () => {
  app = createApplication(testEnv);
  const login = await app.auth.api.signUpEmail({
    body: {
      email: crypto.randomUUID() + "@example.test",
      name: "Native jobs",
      password: "native-test-password-123",
    },
  });
  actor = {
    userId: login.user.id,
    headers: new Headers({ authorization: `Bearer ${login.token}` }),
  };
  tenantId = (
    await run(
      app.execute(
        "createOrganization",
        { name: "Native", slug: crypto.randomUUID() },
        actor,
      ),
    )
  ).id;
  otherTenant = (
    await run(
      app.execute(
        "createOrganization",
        { name: "Other", slug: crypto.randomUUID() },
        actor,
      ),
    )
  ).id;
  await run(credit((s) => s.grant("native-fixture", 50)));
});
it("reserves before dispatch, scopes receipts by consumer and settles completion once", async () => {
  const request = input();
  await run(service((s) => s.request(request)));
  await run(
    service((s) =>
      s.request({
        ...request,
        input: { nested: { a: 1, b: 2 }, hello: "world" },
      }),
    ),
  );
  const ready = await run(prepareNativeJob(testEnv, tenantId, request.id));
  expect(ready.status).toBe("ready");
  expect((await run(credit((s) => s.account()))).balance).toBe(47);
  const { placement } = await run(resolveTenant(testEnv, tenantId));
  const message = {
    eventId: nativeEventId("requested", tenantId, request.id),
    tenantId,
    databaseId: placement.databaseId,
  };
  expect((await run(loadNativeDispatch(testEnv, message))).job.id).toBe(
    request.id,
  );
  await run(acceptNativeDelivery(testEnv, message));
  const [event] = await run(
    inTenant(
      testEnv,
      tenantId,
      Outbox.use((s) => s.get(message.eventId)),
      Outbox.Live,
    ),
  );
  expect(event.publishedAt).toBeNull();
  await run(service((s) => s.complete(request.id, "succeeded", { ok: true })));
  await run(settleNativeJob(testEnv, tenantId, request.id));
  await run(settleNativeJob(testEnv, tenantId, request.id));
  expect(
    (await run(credit((s) => s.usagePage()))).items.filter(
      (row) => row.reservationId === request.id,
    ),
  ).toHaveLength(1);
  expect((await run(credit((s) => s.account()))).balance).toBe(47);
});
it("cancels with durable completion and rejects changed retries, wrong tenant and stale placement", async () => {
  const request = input();
  await run(service((s) => s.request(request)));
  await run(prepareNativeJob(testEnv, tenantId, request.id));
  await expect(
    run(service((s) => s.request({ ...request, credits: 4 }))),
  ).rejects.toMatchObject({ code: "conflict" });
  await expect(
    run(service((s) => s.get(request.id), otherTenant)),
  ).rejects.toMatchObject({ code: "not_found" });
  await expect(
    run(
      loadNativeDispatch(testEnv, {
        eventId: nativeEventId("requested", tenantId, request.id),
        tenantId,
        databaseId: "wrong",
      }),
    ),
  ).rejects.toMatchObject({ code: "conflict" });
  await run(service((s) => s.cancel(request.id)));
  const result = await run(
    service((s) => s.complete(request.id, "succeeded", { ok: true })),
  );
  expect(result.status).toBe("cancelled");
  await run(settleNativeJob(testEnv, tenantId, request.id));
  expect((await run(credit((s) => s.account()))).balance).toBe(50);
  const [event] = await run(
    inTenant(
      testEnv,
      tenantId,
      Outbox.use((s) => s.get(nativeEventId("completed", tenantId, request.id))),
      Outbox.Live,
    ),
  );
  expect(event.type).toBe("native.completed");
});
it("expires lost completions and never charges a job without an accepted success", async () => {
  const request = { ...input(), deadlineAt: Date.now() + 1000 };
  await run(service((s) => s.request(request)));
  await run(prepareNativeJob(testEnv, tenantId, request.id));
  await new Promise((resolve) => setTimeout(resolve, 1050));
  await expect(
    run(service((s) => s.complete(request.id, "succeeded", {}))),
  ).rejects.toMatchObject({ code: "conflict" });
  const job = await run(settleNativeJob(testEnv, tenantId, request.id));
  expect(job.status).toBe("cancelled");
  expect((await run(credit((s) => s.account()))).balance).toBe(50);
});

/** Runs `action` with Sentry configured, and returns what reached it. */
const reportsFrom = async (
  action: (reporting: typeof testEnv & { SENTRY_DSN: string }) => Promise<void>,
) => {
  const transport = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response());
  try {
    await action({ ...testEnv, SENTRY_DSN: TEST_SENTRY_DSN });
    return sentryReports(transport.mock.calls);
  } finally {
    transport.mockRestore();
  }
};

it("reports a job no worker finished by its deadline once, and not one the user left unapproved", async () => {
  const lost = input();
  const { credits: _credits, ...metered } = input();
  await run(service((s) => s.request(lost)));
  await run(
    service((s) =>
      s.request({
        ...metered,
        billing: {
          mode: "metered",
          budgetCredits: 10,
          pricingPolicyId: "standard-v1",
        },
      }),
    ),
  );
  await run(prepareNativeJob(testEnv, tenantId, lost.id));
  await run(prepareNativeJob(testEnv, tenantId, metered.id));
  await run(service((s) => s.checkpoint(metered.id, {}, true)));
  const late = Math.max(lost.deadlineAt, metered.deadlineAt) + 1;

  const reports = await reportsFrom(async (reporting) => {
    for (const id of [lost.id, lost.id, metered.id])
      expect(
        (await run(settleNativeJob(reporting, tenantId, id, late))).status,
      ).toBe("cancelled");
  });
  expect(reports).toEqual([
    {
      type: "NativeJobUnfinished",
      value: "No worker finished a native job before its deadline",
      environment: "local",
      tags: { target: "rendering" },
    },
  ]);
});

it("reports a job request that failed for five days once, and not one that will be tried again", async () => {
  await run(drainNativeCreatedEvents(testEnv, env.SHARD_0, 100));
  const tenant = `missing-tenant-${crypto.randomUUID()}`;
  const day = 24 * 60 * 60 * 1000;
  for (const age of [6 * day, day])
    await env.SHARD_0.prepare(
      "INSERT INTO domain_events (id, tenant_id, type, payload, created_at) VALUES (?, ?, 'native.job.created', ?, ?)",
    )
      .bind(
        crypto.randomUUID(),
        tenant,
        JSON.stringify({ jobId: "missing" }),
        Date.now() - age,
      )
      .run();

  const reports = await reportsFrom(async (reporting) => {
    const drain = () => run(drainNativeCreatedEvents(reporting, env.SHARD_0));
    expect(await drain()).toMatchObject({ failed: 2 });
    expect(await drain()).toMatchObject({ failed: 0 });
  });
  expect(reports).toEqual([
    {
      type: "EventDeliveryFailed",
      value: "An outbox event failed for five days and will not be tried again",
      environment: "local",
      tags: { event: "native.job.created", code: "unavailable" },
    },
  ]);
});

it("rejects racing incompatible completions and preserves the winning durable result", async () => {
  const request = input();
  await run(service((s) => s.request(request)));
  await run(prepareNativeJob(testEnv, tenantId, request.id));
  const results = await Promise.allSettled([
    run(service((s) => s.complete(request.id, "succeeded", { winner: "a" }))),
    run(service((s) => s.complete(request.id, "succeeded", { winner: "b" }))),
  ]);
  expect(
    results.filter((result) => result.status === "fulfilled"),
  ).toHaveLength(1);
  expect(results.filter((result) => result.status === "rejected")).toHaveLength(
    1,
  );
  await run(settleNativeJob(testEnv, tenantId, request.id));
  expect(
    (await run(credit((s) => s.usagePage()))).items.filter(
      (row) => row.reservationId === request.id,
    ),
  ).toHaveLength(1);
});

it("requires current credentials for native requests", async () => {
  await expect(
    run(app.execute("requestNativeJob", { tenantId, ...input() })),
  ).rejects.toMatchObject({ code: "unauthorized" });
});
it("pauses metered work durably and funds an idempotent approval before publishing its resume event", async () => {
  const { executeNativeMeter } = await import("./metered-jobs");
  const job = { ...input(), id: "j".repeat(128) };
  const { credits: _credits, ...base } = job;
  await run(
    app.execute(
      "requestNativeJob",
      {
        tenantId,
        ...base,
        billing: {
          mode: "metered",
          budgetCredits: 10,
          pricingPolicyId: "standard-v1",
        },
      },
      actor,
    ),
  );
  await run(prepareNativeJob(testEnv, tenantId, job.id));
  const { placement } = await run(resolveTenant(testEnv, tenantId));
  const message = {
    tenantId,
    databaseId: placement.databaseId,
    eventId: nativeEventId("requested", tenantId, job.id),
  };
  expect(
    (
      await run(
        executeNativeMeter(testEnv, message, {
          action: "allocate",
          actionId: "large",
          operation: "fake",
          maxCredits: 20,
        }),
      )
    ).value,
  ).toBeNull();
  await run(
    executeNativeMeter(testEnv, message, {
      action: "pause",
      requestedBudgetCredits: 20,
      checkpoint: { next: "large" },
    }),
  );
  expect((await run(service((s) => s.get(job.id)))).status).toBe(
    "awaiting_approval",
  );
  const details = await run(
    app.execute("nativeBudget", { tenantId, id: job.id }, actor),
  );
  const request = details.requests[0];
  await expect(
    run(
      app.execute(
        "approveNativeBudget",
        {
          tenantId,
          id: job.id,
          requestId: request.id,
          expectedRevision: 0,
          newBudgetCredits: 15,
        },
        actor,
      ),
    ),
  ).rejects.toMatchObject({ code: "conflict" });
  const approval = {
    tenantId,
    id: job.id,
    requestId: request.id,
    expectedRevision: 0,
    newBudgetCredits: 30,
  };
  await run(app.execute("approveNativeBudget", approval, actor));
  await run(app.execute("approveNativeBudget", approval, actor));
  expect((await run(credit((s) => s.account()))).balance).toBe(20);
  const resume = await run(
    loadNativeDispatch(testEnv, {
      ...message,
      eventId: await nativeResumeEventId(job.id, request.id, tenantId),
    }),
  );
  expect(resume.event.type).toBe("native.resumed");
  expect(resume.job.status).toBe("ready");
  expect(resume.job.checkpoint).toEqual({ next: "large" });
  expect(resume.job.deadlineAt).toBe(job.deadlineAt);
  await run(service((s) => s.cancel(job.id)));
  await run(settleNativeJob(testEnv, tenantId, job.id));
  expect((await run(credit((s) => s.account()))).balance).toBe(50);
});
it("lets members inspect budgets while requiring an administrator for decisions", async () => {
  const { connect } = await import("@tx-agent-kit/runtime");
  const { member } = await import("@domains/organization");
  const { createMemberFactory } =
    await import("@domains/organization/testing");
  const job = input(),
    { credits: _credits, ...base } = job;
  await run(
    app.execute(
      "requestNativeJob",
      {
        tenantId,
        ...base,
        billing: {
          mode: "metered",
          budgetCredits: 10,
          pricingPolicyId: "standard-v1",
        },
      },
      actor,
    ),
  );
  await run(prepareNativeJob(testEnv, tenantId, job.id));
  const login = await app.auth.api.signUpEmail({
    body: {
      email: `${crypto.randomUUID()}@example.test`,
      name: "Member",
      password: "native-member-password-123",
    },
  });
  await connect(testEnv.CONTROL_DB)
    .insert(member)
    .values(
      createMemberFactory({
        organizationId: tenantId,
        userId: login.user.id,
        role: "member",
      }),
    );
  const reader = {
    userId: login.user.id,
    headers: new Headers({ authorization: `Bearer ${login.token}` }),
  };
  expect(
    (await run(app.execute("nativeBudget", { tenantId, id: job.id }, reader)))
      .budget.limitCredits,
  ).toBe(10);
  await expect(
    run(
      app.execute(
        "approveNativeBudget",
        {
          tenantId,
          id: job.id,
          requestId: "fake",
          expectedRevision: 0,
          newBudgetCredits: 20,
        },
        reader,
      ),
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
});
it("rejects unknown pricing policies including object prototype names", async () => {
  const { credits: _credits, ...job } = input();
  for (const pricingPolicyId of ["missing", "__proto__", "constructor"])
    await expect(
      run(
        app.execute(
          "requestNativeJob",
          {
            tenantId,
            ...job,
            billing: { mode: "metered", budgetCredits: 10, pricingPolicyId },
          },
          actor,
        ),
      ),
    ).rejects.toMatchObject({ code: "invalid" });
});

it("forbids org admins from pre-reserving, releasing, or zero-committing native job reservations", async () => {
  const preReserveId = crypto.randomUUID();
  await expect(
    run(
      app.execute(
        "reserveCredits",
        {
          tenantId,
          id: preReserveId,
          amount: 3,
          operation: "native:rendering:smoke",
        },
        actor,
      ),
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
  expect((await run(credit((s) => s.account()))).balance).toBe(50);

  const request = input();
  await run(service((s) => s.request(request)));
  await run(prepareNativeJob(testEnv, tenantId, request.id));
  expect((await run(credit((s) => s.account()))).balance).toBe(47);

  await expect(
    run(app.execute("releaseCredits", { tenantId, id: request.id }, actor)),
  ).rejects.toMatchObject({ code: "forbidden" });

  await expect(
    run(
      app.execute(
        "commitCredits",
        { tenantId, id: request.id, amount: 0 },
        actor,
      ),
    ),
  ).rejects.toMatchObject({ code: "forbidden" });

  expect((await run(credit((s) => s.account()))).balance).toBe(47);
});

it("never releases active ready or succeeded native job reservations via expiredReservations or releaseExpiredInternal", async () => {
  const readyJob = input();
  const succeededJob = input();
  const abandonedReservationId = crypto.randomUUID();
  await run(service((s) => s.request(readyJob)));
  await run(prepareNativeJob(testEnv, tenantId, readyJob.id));
  await run(service((s) => s.request(succeededJob)));
  await run(prepareNativeJob(testEnv, tenantId, succeededJob.id));
  await run(
    service((s) => s.complete(succeededJob.id, "succeeded", { done: true })),
  );
  await run(credit((s) => s.reserve(abandonedReservationId, 5, "custom:work")));
  // Balance: 50 - 3 (readyJob) - 3 (succeededJob) - 5 (abandoned) = 39
  expect((await run(credit((s) => s.account()))).balance).toBe(39);

  const past = Date.now() - 60_000;
  await env.SHARD_0.prepare(
    "UPDATE credit_reservations SET expires_at = ? WHERE tenant_id = ? AND id IN (?, ?, ?)",
  )
    .bind(past, tenantId, readyJob.id, succeededJob.id, abandonedReservationId)
    .run();

  const expired = await run(expiredReservations(env.SHARD_0));
  const tenantExpiredIds = expired
    .filter((row) => row.tenant_id === tenantId)
    .map((row) => row.id);
  expect(tenantExpiredIds).not.toContain(readyJob.id);
  expect(tenantExpiredIds).not.toContain(succeededJob.id);
  expect(tenantExpiredIds).toContain(abandonedReservationId);

  // Even calling releaseExpiredReservation / releaseExpiredInternal directly on active or succeeded
  // native jobs must atomically no-op and never refund credits!
  const readyAttempt = await run(
    releaseExpiredReservation(env.SHARD_0, testEnv, {
      id: readyJob.id,
      tenant_id: tenantId,
    }),
  );
  expect(readyAttempt).toEqual({ released: false });

  const succeededAttempt = await run(
    releaseExpiredReservation(env.SHARD_0, testEnv, {
      id: succeededJob.id,
      tenant_id: tenantId,
    }),
  );
  expect(succeededAttempt).toEqual({ released: false });

  // Abandoned custom reservation IS released cleanly.
  const customAttempt = await run(
    releaseExpiredReservation(env.SHARD_0, testEnv, {
      id: abandonedReservationId,
      tenant_id: tenantId,
    }),
  );
  expect(customAttempt).toEqual({ released: true });
  expect((await run(credit((s) => s.account()))).balance).toBe(44);
});

it("allows two tenants on the same shard to create and run native_jobs with the same id without collision", async () => {
  const sharedJobId = `shared-job-${crypto.randomUUID()}`;
  const deadline = Date.now() + 60_000;
  await run(
    inTenant(
      testEnv,
      otherTenant,
      Credits.use((s) => s.grant("other-shared-seed", 50)),
      Credits.Live,
    ),
  );

  const jobA = await run(
    service(
      (s) =>
        s.request({
          id: sharedJobId,
          target: "rendering",
          kind: "smoke",
          input: { tenant: "A" },
          credits: 4,
          deadlineAt: deadline,
        }),
      tenantId,
    ),
  );
  const jobB = await run(
    service(
      (s) =>
        s.request({
          id: sharedJobId,
          target: "rendering",
          kind: "smoke",
          input: { tenant: "B" },
          credits: 6,
          deadlineAt: deadline,
        }),
      otherTenant,
    ),
  );
  expect(jobA.id).toBe(sharedJobId);
  expect(jobA.tenantId).toBe(tenantId);
  expect(jobB.id).toBe(sharedJobId);
  expect(jobB.tenantId).toBe(otherTenant);

  await run(prepareNativeJob(testEnv, tenantId, sharedJobId));
  await run(prepareNativeJob(testEnv, otherTenant, sharedJobId));

  await run(
    service((s) => s.complete(sharedJobId, "succeeded", { from: "A" }), tenantId),
  );
  await run(settleNativeJob(testEnv, tenantId, sharedJobId));

  // Tenant A succeeded and committed 4 credits; Tenant B remains ready with 6 credits reserved.
  expect((await run(service((s) => s.get(sharedJobId), tenantId))).status).toBe(
    "succeeded",
  );
  expect(
    (await run(service((s) => s.get(sharedJobId), otherTenant))).status,
  ).toBe("ready");
  expect((await run(credit((s) => s.account()))).balance).toBe(46);
  expect(
    (
      await run(
        inTenant(
          testEnv,
          otherTenant,
          Credits.use((s) => s.account()),
          Credits.Live,
        ),
      )
    ).balance,
  ).toBe(44);
});

it("isolates cross-tenant event_deliveries and correlates tenant_id when pruning domain_events", async () => {
  const sharedEventId = `shared-event-${crypto.randomUUID()}`;
  const oldTime = Date.now() - 40 * 86400000;

  await run(
    inTenant(
      testEnv,
      tenantId,
      Outbox.use((s) => s.delivered(sharedEventId, "temporal")),
      Outbox.Live,
    ),
  );
  await run(
    inTenant(
      testEnv,
      otherTenant,
      Outbox.use((s) => s.deliveryFailed(sharedEventId, 1)),
      Outbox.Live,
    ),
  );

  // Tenant A's accepted receipt must not be overwritten by Tenant B's failure on the same eventId.
  const [deliveryA] = await run(
    inTenant(
      testEnv,
      tenantId,
      Outbox.use((s) => s.delivery(sharedEventId, "temporal")),
      Outbox.Live,
    ),
  );
  const [deliveryB] = await run(
    inTenant(
      testEnv,
      otherTenant,
      Outbox.use((s) => s.delivery(sharedEventId, "temporal")),
      Outbox.Live,
    ),
  );
  expect(deliveryA?.status).toBe("accepted");
  expect(deliveryB?.status).toBe("pending");

  // Native domain_events are tenant-namespaced and pruneTransientRecords correlates tenant_id.
  const jobIdB = crypto.randomUUID();
  const reqB = { ...input(), id: jobIdB };
  await run(
    inTenant(
      testEnv,
      otherTenant,
      Credits.use((s) => s.grant("other-seed", 50)),
      Credits.Live,
    ),
  );
  await run(service((s) => s.request(reqB), otherTenant));
  await run(prepareNativeJob(testEnv, otherTenant, jobIdB));

  // Insert an old accepted delivery owned by tenantId referencing otherTenant's eventIdB.
  // pruneTransientRecords MUST correlate tenant_id and never delete otherTenant's domain_events row.
  const eventIdB = nativeEventId("requested", otherTenant, jobIdB);
  await env.SHARD_0.prepare(
    "INSERT INTO event_deliveries (id, tenant_id, event_id, consumer, status, attempts, next_attempt_at, accepted_at) VALUES (?, ?, ?, 'temporal', 'accepted', 1, 0, ?)",
  )
    .bind(`${tenantId}:temporal:${eventIdB}`, tenantId, eventIdB, oldTime)
    .run();
  await run(pruneTransientRecords(env.SHARD_0));
  const [stillPresentForB] = await run(
    inTenant(
      testEnv,
      otherTenant,
      Outbox.use((s) => s.get(eventIdB)),
      Outbox.Live,
    ),
  );
  expect(stillPresentForB).toBeDefined();
});

it("only resumes a metered native job after all uncertain actions are reconciled", async () => {
  const { executeNativeMeter } = await import("./metered-jobs");
  const { credits: _credits, ...base } = input();
  await run(
    app.execute(
      "requestNativeJob",
      {
        tenantId,
        ...base,
        billing: {
          mode: "metered",
          budgetCredits: 20,
          pricingPolicyId: "standard-v1",
        },
      },
      actor,
    ),
  );
  await run(prepareNativeJob(testEnv, tenantId, base.id));
  const { placement } = await run(resolveTenant(testEnv, tenantId));
  const message = {
    tenantId,
    databaseId: placement.databaseId,
    eventId: nativeEventId("requested", tenantId, base.id),
  };

  // Allocate and claim both concurrent provider actions while budget is active, then mark both uncertain.
  for (const actionId of ["a1", "a2"]) {
    await run(
      executeNativeMeter(testEnv, message, {
        action: "allocate",
        actionId,
        operation: "model",
        maxCredits: 5,
      }),
    );
    await run(
      executeNativeMeter(testEnv, message, { action: "claim", actionId }),
    );
  }
  for (const actionId of ["a1", "a2"]) {
    await run(
      executeNativeMeter(testEnv, message, { action: "uncertain", actionId }),
    );
  }
  await run(service((s) => s.checkpoint(base.id, { step: 1 }, true)));
  expect((await run(service((s) => s.get(base.id)))).status).toBe(
    "awaiting_approval",
  );

  // Reconciling only a1 leaves a2 uncertain: budget stays in reconciliation and job MUST NOT resume!
  const afterFirst = await run(
    app.execute(
      "reconcileNativeUsage",
      {
        tenantId,
        id: base.id,
        actionId: "a1",
        actualCredits: 2,
        evidence: "inv-a1",
      },
      actor,
    ),
  );
  expect(afterFirst.status).toBe("reconciliation");
  expect((await run(service((s) => s.get(base.id)))).status).toBe(
    "awaiting_approval",
  );
  const [prematureResume] = await run(
    inTenant(
      testEnv,
      tenantId,
      Outbox.use((s) =>
        s.get(nativeEventId("requested", tenantId, base.id)),
      ),
      Outbox.Live,
    ),
  );
  expect(prematureResume).toBeDefined();
  const [noResumeEvent] = await run(
    inTenant(
      testEnv,
      tenantId,
      Outbox.use((s) =>
        Effect.promise(() =>
          nativeResumeEventId(base.id, "reconcile:a1", tenantId),
        ).pipe(Effect.flatMap((eventId) => s.get(eventId))),
      ),
      Outbox.Live,
    ),
  );
  expect(noResumeEvent).toBeUndefined();

  // Reconciling a2 completes reconciliation: budget becomes active and job resumes!
  const afterSecond = await run(
    app.execute(
      "reconcileNativeUsage",
      {
        tenantId,
        id: base.id,
        actionId: "a2",
        actualCredits: 3,
        evidence: "inv-a2",
      },
      actor,
    ),
  );
  expect(afterSecond.status).toBe("active");
  expect((await run(service((s) => s.get(base.id)))).status).toBe("ready");
  const resumeEventId = await nativeResumeEventId(
    base.id,
    "reconcile:a2",
    tenantId,
  );
  const resumed = await run(
    loadNativeDispatch(testEnv, { ...message, eventId: resumeEventId }),
  );
  expect(resumed.event.type).toBe("native.resumed");
});

it("drains native.job.created outbox events into ready jobs and marks creation events published", async () => {
  const request = input();
  await run(service((s) => s.request(request)));
  const createdEventId = nativeEventId("created", tenantId, request.id);

  const [beforeEvent] = await run(
    inTenant(
      testEnv,
      tenantId,
      Outbox.use((s) => s.get(createdEventId)),
      Outbox.Live,
    ),
  );
  expect(beforeEvent?.publishedAt).toBeNull();

  const drained = await run(drainNativeCreatedEvents(testEnv, env.SHARD_0));
  expect(drained.fetched).toBeGreaterThanOrEqual(1);
  expect(drained.processed).toBeGreaterThanOrEqual(1);
  expect(drained.failed).toBe(0);

  const job = await run(service((s) => s.get(request.id)));
  expect(job.status).toBe("ready");
  expect((await run(credit((s) => s.account()))).balance).toBe(47);

  const [afterEvent] = await run(
    inTenant(
      testEnv,
      tenantId,
      Outbox.use((s) => s.get(createdEventId)),
      Outbox.Live,
    ),
  );
  expect(typeof afterEvent?.publishedAt).toBe("number");

  const second = await run(drainNativeCreatedEvents(testEnv, env.SHARD_0));
  expect(second).toEqual({ fetched: 0, processed: 0, failed: 0 });
});

it("sweeps overdue active native jobs and unsettled terminal native jobs via sweepOverdueNativeJobs", async () => {
  const overdueReq = input();
  const completedReq = input();

  await run(service((s) => s.request(overdueReq)));
  await run(prepareNativeJob(testEnv, tenantId, overdueReq.id));
  await run(service((s) => s.request(completedReq)));
  await run(prepareNativeJob(testEnv, tenantId, completedReq.id));
  await run(
    service((s) => s.complete(completedReq.id, "succeeded", { ok: true })),
  );
  // 50 - 3 (overdueReq) - 3 (completedReq) = 44
  expect((await run(credit((s) => s.account()))).balance).toBe(44);

  const futureNow = Math.max(overdueReq.deadlineAt, completedReq.deadlineAt) + 5_000;
  const swept = await run(
    sweepOverdueNativeJobs(testEnv, env.SHARD_0, futureNow),
  );
  expect(swept.settled).toBeGreaterThanOrEqual(2);
  expect(swept.failed).toBe(0);

  // Overdue job expired -> cancelled and 3 credits released; succeeded job -> committed (3 credits kept).
  expect((await run(service((s) => s.get(overdueReq.id)))).status).toBe(
    "cancelled",
  );
  expect((await run(service((s) => s.get(completedReq.id)))).status).toBe(
    "succeeded",
  );
  expect((await run(credit((s) => s.account()))).balance).toBe(47);
  expect(
    (await run(credit((s) => s.usagePage()))).items.filter(
      (row) => row.reservationId === completedReq.id,
    ),
  ).toHaveLength(1);

  const resweep = await run(
    sweepOverdueNativeJobs(testEnv, env.SHARD_0, futureNow),
  );
  expect(resweep).toEqual({ settled: 0, failed: 0 });
});

it("protects mixed-case native:% reservations from expired-reservation sweeps on case-sensitive Postgres", async () => {
  const mixedCaseId = crypto.randomUUID();
  await run(
    credit((s) => s.reserveInternal(mixedCaseId, 4, "Native:rendering:smoke")),
  );
  expect((await run(credit((s) => s.account()))).balance).toBe(46);

  const past = Date.now() - 60_000;
  await env.SHARD_0.prepare(
    "UPDATE credit_reservations SET expires_at = ? WHERE tenant_id = ? AND id = ?",
  )
    .bind(past, tenantId, mixedCaseId)
    .run();

  const expired = await run(expiredReservations(env.SHARD_0));
  expect(
    expired.some((row) => row.tenant_id === tenantId && row.id === mixedCaseId),
  ).toBe(false);

  const releaseAttempt = await run(
    releaseExpiredReservation(env.SHARD_0, testEnv, {
      id: mixedCaseId,
      tenant_id: tenantId,
    }),
  );
  expect(releaseAttempt).toEqual({ released: false });
  expect((await run(credit((s) => s.account()))).balance).toBe(46);
});

it("settles orphaned held budget_fundings reservations on closed job_budgets via sweepOverdueNativeJobs", async () => {
  const { executeNativeMeter } = await import("./metered-jobs");
  const { credits: _credits, ...base } = input();

  await run(
    app.execute(
      "requestNativeJob",
      {
        tenantId,
        ...base,
        billing: {
          mode: "metered",
          budgetCredits: 10,
          pricingPolicyId: "standard-v1",
        },
      },
      actor,
    ),
  );
  await run(prepareNativeJob(testEnv, tenantId, base.id));
  const { placement } = await run(resolveTenant(testEnv, tenantId));
  const message = {
    tenantId,
    databaseId: placement.databaseId,
    eventId: nativeEventId("requested", tenantId, base.id),
  };

  // Pause and approve a budget increase so the job has TWO budget_fundings rows:
  // initial funding (reservation_id = base.id, 10 credits) + increase funding (15 credits).
  await run(
    executeNativeMeter(testEnv, message, {
      action: "pause",
      requestedBudgetCredits: 15,
      checkpoint: { step: 1 },
    }),
  );
  const details = await run(
    app.execute("nativeBudget", { tenantId, id: base.id }, actor),
  );
  await run(
    app.execute(
      "approveNativeBudget",
      {
        tenantId,
        id: base.id,
        requestId: details.requests[0].id,
        expectedRevision: 0,
        newBudgetCredits: 25,
      },
      actor,
    ),
  );
  // 50 - 10 (initial) - 15 (increase) = 25 remaining
  expect((await run(credit((s) => s.account()))).balance).toBe(25);

  // Mark job succeeded and simulate a partial Metering.close() crash:
  // job_budgets is already 'closed' and initial reservation (id = base.id) is already released,
  // while the budget-increase reservation in budget_fundings is STILL 'held'.
  await run(service((s) => s.complete(base.id, "succeeded", { ok: true })));
  await run(credit((s) => s.releaseInternal(base.id)));
  await env.SHARD_0.prepare(
    "UPDATE job_budgets SET status = 'closed', spent_credits = 0 WHERE tenant_id = ? AND job_id = ?",
  )
    .bind(tenantId, base.id)
    .run();

  const heldBefore = await env.SHARD_0.prepare(
    `SELECT r.id, r.state
     FROM budget_fundings f
     JOIN credit_reservations r
       ON r.tenant_id = f.tenant_id AND r.id = f.reservation_id
     WHERE f.tenant_id = ? AND f.job_id = ? AND r.state = 'held'`,
  )
    .bind(tenantId, base.id)
    .all<{ id: string; state: string }>();
  expect(heldBefore.results).toHaveLength(1);
  expect(heldBefore.results[0]?.id).not.toBe(base.id);

  // sweepOverdueNativeJobs detects the orphaned held budget_fundings row and settles it cleanly.
  const swept = await run(sweepOverdueNativeJobs(testEnv, env.SHARD_0));
  expect(swept.settled).toBeGreaterThanOrEqual(1);
  expect(swept.failed).toBe(0);
  expect((await run(credit((s) => s.account()))).balance).toBe(50);

  const heldAfter = await env.SHARD_0.prepare(
    `SELECT r.id
     FROM budget_fundings f
     JOIN credit_reservations r
       ON r.tenant_id = f.tenant_id AND r.id = f.reservation_id
     WHERE f.tenant_id = ? AND f.job_id = ? AND r.state = 'held'`,
  )
    .bind(tenantId, base.id)
    .all<{ id: string }>();
  expect(heldAfter.results).toHaveLength(0);
});

it("backs off poison native.job.created events in event_deliveries without starving valid jobs", async () => {
  // Drain any leftover native.job.created rows from earlier tests on the shared shard.
  await run(drainNativeCreatedEvents(testEnv, env.SHARD_0, 100));

  const now = Date.now();
  const unplacedTenant = `missing-tenant-${crypto.randomUUID()}`;
  const poisonEventId = `poison-native-created-${crypto.randomUUID()}`;
  const expiredPoisonEventId = `dead-native-created-${crypto.randomUUID()}`;

  // Insert a poison native.job.created event for an unplaced tenant BEFORE a valid job,
  // plus a >5-day-old poison event that must dead-letter immediately on failure.
  await env.SHARD_0.batch([
    env.SHARD_0.prepare(
      "INSERT INTO domain_events (id, tenant_id, type, payload, created_at) VALUES (?, ?, 'native.job.created', ?, ?)",
    ).bind(
      expiredPoisonEventId,
      unplacedTenant,
      JSON.stringify({ jobId: "missing-job-old" }),
      now - 6 * 24 * 60 * 60 * 1000,
    ),
    env.SHARD_0.prepare(
      "INSERT INTO domain_events (id, tenant_id, type, payload, created_at) VALUES (?, ?, 'native.job.created', ?, ?)",
    ).bind(
      poisonEventId,
      unplacedTenant,
      JSON.stringify({ jobId: "missing-job-recent" }),
      now - 60_000,
    ),
  ]);

  const validRequest = input();
  await run(service((s) => s.request(validRequest)));

  // First drain with limit=1 picks the oldest poison event and dead-letters it.
  const firstDrain = await run(drainNativeCreatedEvents(testEnv, env.SHARD_0, 1));
  expect(firstDrain).toEqual({ fetched: 1, processed: 0, failed: 1 });
  const deadRow = await env.SHARD_0.prepare(
    "SELECT status, attempts, next_attempt_at FROM event_deliveries WHERE id = ?",
  )
    .bind(`${unplacedTenant}:worker:${expiredPoisonEventId}`)
    .first<{ status: string; attempts: number; next_attempt_at: number }>();
  expect(deadRow?.status).toBe("dead");
  expect(deadRow?.attempts).toBe(1);

  // Second drain with limit=1 skips the dead event, picks the recent poison event, and backs it off.
  const secondDrain = await run(drainNativeCreatedEvents(testEnv, env.SHARD_0, 1));
  expect(secondDrain).toEqual({ fetched: 1, processed: 0, failed: 1 });
  const backedOffRow = await env.SHARD_0.prepare(
    "SELECT status, attempts, next_attempt_at FROM event_deliveries WHERE id = ?",
  )
    .bind(`${unplacedTenant}:worker:${poisonEventId}`)
    .first<{ status: string; attempts: number; next_attempt_at: number }>();
  expect(backedOffRow?.status).toBe("pending");
  expect(backedOffRow?.attempts).toBe(1);
  expect(backedOffRow?.next_attempt_at).toBeGreaterThan(now);

  // Third drain with limit=1 MUST skip both poison events and process the valid job!
  const thirdDrain = await run(drainNativeCreatedEvents(testEnv, env.SHARD_0, 1));
  expect(thirdDrain).toEqual({ fetched: 1, processed: 1, failed: 0 });
  expect((await run(service((s) => s.get(validRequest.id)))).status).toBe("ready");

  // Re-triggering the recent poison event after its backoff window increments attempts with larger exponential backoff.
  await env.SHARD_0.prepare(
    "UPDATE event_deliveries SET next_attempt_at = ? WHERE id = ?",
  )
    .bind(now - 1, `${unplacedTenant}:worker:${poisonEventId}`)
    .run();
  const retryDrain = await run(drainNativeCreatedEvents(testEnv, env.SHARD_0, 1));
  expect(retryDrain).toEqual({ fetched: 1, processed: 0, failed: 1 });
  const retriedRow = await env.SHARD_0.prepare(
    "SELECT status, attempts, next_attempt_at FROM event_deliveries WHERE id = ?",
  )
    .bind(`${unplacedTenant}:worker:${poisonEventId}`)
    .first<{ status: string; attempts: number; next_attempt_at: number }>();
  expect(retriedRow?.status).toBe("pending");
  expect(retriedRow?.attempts).toBe(2);
  expect(retriedRow?.next_attempt_at).toBeGreaterThanOrEqual(now + 110_000);
});

it("allows NativeJobs.complete(..., 'failed', ...) from awaiting_approval while still rejecting 'succeeded'", async () => {
  const { executeNativeMeter } = await import("./metered-jobs");
  const { credits: _credits, ...base } = input();

  await run(
    app.execute(
      "requestNativeJob",
      {
        tenantId,
        ...base,
        billing: {
          mode: "metered",
          budgetCredits: 10,
          pricingPolicyId: "standard-v1",
        },
      },
      actor,
    ),
  );
  await run(prepareNativeJob(testEnv, tenantId, base.id));
  const { placement } = await run(resolveTenant(testEnv, tenantId));
  const message = {
    tenantId,
    databaseId: placement.databaseId,
    eventId: nativeEventId("requested", tenantId, base.id),
  };

  await run(
    executeNativeMeter(testEnv, message, {
      action: "pause",
      requestedBudgetCredits: 20,
      checkpoint: { step: "paused" },
    }),
  );
  expect((await run(service((s) => s.get(base.id)))).status).toBe(
    "awaiting_approval",
  );

  // Completing with "succeeded" while awaiting_approval MUST still be rejected.
  await expect(
    run(service((s) => s.complete(base.id, "succeeded", { ok: true }))),
  ).rejects.toMatchObject({ code: "conflict" });

  // Completing with "failed" from awaiting_approval MUST succeed and allow clean settlement.
  const failedJob = await run(
    service((s) =>
      s.complete(base.id, "failed", { error: "aborted while paused" }),
    ),
  );
  expect(failedJob.status).toBe("failed");
  expect(failedJob.result).toEqual({ error: "aborted while paused" });

  await run(settleNativeJob(testEnv, tenantId, base.id));
  expect((await run(credit((s) => s.account()))).balance).toBe(50);
});
