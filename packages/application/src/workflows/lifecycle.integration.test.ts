import { emailPreferencesFactory } from "@domains/email/testing";
import { domainEvents } from "@domains/outbox/schema";
import { connect, logging, run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { testSentry, workerContext } from "@tx-agent-kit/testing";
import { and, eq } from "drizzle-orm";
import { Schema } from "effect";
import { assert, beforeEach, expect, it, vi } from "vitest";
import { createApplication } from "../application";
import { applyStripeEvent } from "./billing-events";
import { sendPendingEmails, sweepCampaigns } from "./email-jobs";
import { announceEvent, notifyEventRecipient } from "./event-jobs";
import { captureDomainEvent } from "./lifecycle-jobs";
import { sweepUntilDone } from "./sweep-jobs";
import { stripeEvent } from "../testing";

const DAY_MS = 24 * 60 * 60 * 1000;
const db = env.SHARD_0;

// Other test files leave due work in this database, and one sweep only takes the oldest 50.
beforeEach(() => run(sweepUntilDone(db, env)));

const fixture = async () => {
  const app = createApplication(env);
  const signup = await app.auth.api.signUpEmail({
    body: {
      name: "Ada",
      email: `${crypto.randomUUID()}@example.test`,
      password: "lifecycle-password-123",
    },
  });
  const actor = {
    userId: signup.user.id,
    headers: new Headers({ authorization: `Bearer ${signup.token}` }),
  };
  const org = await run(
    app.execute(
      "createOrganization",
      { name: "Lifecycle", slug: crypto.randomUUID() },
      actor,
    ),
  );
  return { app, actor, tenantId: org.id, email: signup.user.email };
};

/** Handles every recorded event of one type, also when it was handled before. */
const deliver = async (tenantId: string, type: string, target = env) => {
  const events = await connect(db)
    .select()
    .from(domainEvents)
    .where(
      and(eq(domainEvents.tenantId, tenantId), eq(domainEvents.type, type)),
    );
  for (const event of events)
    await run(announceEvent(target, { ...event, attempts: 1 }));
  return events.length;
};

const sweep = (target = env) => run(sweepCampaigns(db, target));

/** Make the tenant's waiting enrollments due, leaving completed ones alone. */
const fastForward = (tenantId: string) =>
  db
    .prepare(
      "UPDATE email_enrollments SET next_step_at = 0 WHERE tenant_id = ? AND completed_at IS NULL",
    )
    .bind(tenantId)
    .run();

/** Age earlier sends so the one-nudge-per-day gap has passed. */
const ageSends = (tenantId: string) =>
  db
    .prepare(
      "UPDATE email_sends SET created_at = created_at - ? WHERE tenant_id = ?",
    )
    .bind(2 * DAY_MS, tenantId)
    .run();

const sends = async (tenantId: string) =>
  (
    await db
      .prepare(
        "SELECT id, subject, body FROM email_sends WHERE tenant_id = ? ORDER BY created_at, id",
      )
      .bind(tenantId)
      .all<{ id: string; subject: string; body: string }>()
  ).results;

const ResendRequest = Schema.Struct({
  to: Schema.String,
  text: Schema.String,
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
const decodeRequest = Schema.decodeSync(Schema.fromJsonString(ResendRequest));

/** Settings that send email, and the emails that Resend was asked to send with them. */
const resend = () => {
  const requests: Array<typeof ResendRequest.Type> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
    requests.push(decodeRequest(String(init?.body)));
    return Promise.resolve(Response.json({ id: "email-fixture" }));
  });
  const live = {
    ...env,
    ENVIRONMENT: "staging" as const,
    RESEND_API_KEY: "test-unused",
    EMAIL_FROM: "sender@example.test",
  };
  return { live, requests };
};

const stripeSubscription = async (
  tenantId: string,
  status: string,
  options: {
    readonly id?: string;
    readonly ageDays?: number;
    readonly laterSeconds?: number;
  } = {},
) => {
  const created =
    Math.floor(Date.now() / 1000) + (options.laterSeconds ?? 0);
  return run(
    applyStripeEvent(
      env,
      await run(
        stripeEvent("customer.subscription.updated", {
        object: "subscription",
        id: options.id ?? `sub_${tenantId}`,
        customer: `cus_${tenantId}`,
        created: created - (options.ageDays ?? 0) * 24 * 60 * 60,
        status,
        metadata: { tenantId },
        items: { data: [{ price: { id: "price_test" } }] },
        }, created),
      ),
    ),
  );
};

it("welcomes a new owner once, replacing the generic update email", async () => {
  const { tenantId } = await fixture();
  expect(await deliver(tenantId, "organization.created")).toBe(1);
  await sweep();
  await deliver(tenantId, "organization.created");
  await sweep();

  const sent = await sends(tenantId);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.id.startsWith("lifecycle:")).toBe(true);
  expect(sent[0]?.body).toContain("Ada");
});

it("sends activation nudges a day apart, then finishes", async () => {
  const { tenantId } = await fixture();
  await deliver(tenantId, "organization.created");
  await sweep();
  await fastForward(tenantId);
  await sweep();
  expect(await sends(tenantId)).toHaveLength(1);

  for (const expected of [2, 3, 3]) {
    await ageSends(tenantId);
    await fastForward(tenantId);
    await sweep();
    expect(await sends(tenantId)).toHaveLength(expected);
  }
});

it("stops activation nudges once the organization gets value, and replays do not revive them", async () => {
  const { app, actor, tenantId } = await fixture();
  await deliver(tenantId, "organization.created");
  await sweep();
  await run(
    app.execute(
      "createFeature",
      { tenantId, title: "First item", description: "" },
      actor,
    ),
  );
  await deliver(tenantId, "feature.created");
  await deliver(tenantId, "organization.created");
  await ageSends(tenantId);
  await fastForward(tenantId);
  await sweep();
  expect(
    (await sends(tenantId)).filter((row) => row.id.startsWith("lifecycle:")),
  ).toHaveLength(1);
});

it("ends an enrollment when its recipient no longer owns the organization", async () => {
  const { actor, tenantId } = await fixture();
  await deliver(tenantId, "organization.created");
  const successor = await fixture();
  await env.CONTROL_DB.prepare(
    "INSERT INTO member (id, organization_id, user_id, role, created_at) SELECT ?, ?, user_id, role, created_at FROM member WHERE organization_id = ?",
  )
    .bind(crypto.randomUUID(), tenantId, successor.tenantId)
    .run();
  await env.CONTROL_DB.prepare(
    "UPDATE member SET role = 'member' WHERE organization_id = ? AND user_id = ?",
  )
    .bind(tenantId, actor.userId)
    .run();
  await sweep();
  expect(await sends(tenantId)).toHaveLength(0);
  const live = await db
    .prepare(
      "SELECT id FROM email_enrollments WHERE tenant_id = ? AND completed_at IS NULL AND next_step_at <= ?",
    )
    .bind(tenantId, Date.now())
    .all();
  expect(live.results).toHaveLength(0);
});

it("LIFECYCLE_EMAILS=off enrolls nobody and keeps the generic email", async () => {
  const { tenantId } = await fixture();
  const off = { ...env, LIFECYCLE_EMAILS: "off" };
  await deliver(tenantId, "organization.created", off);
  await sweep(off);
  const sent = await sends(tenantId);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.id.startsWith("lifecycle:")).toBe(false);
});

it("thanks a new subscriber once and never a long-standing one", async () => {
  const { tenantId } = await fixture();
  await stripeSubscription(tenantId, "trialing");
  await stripeSubscription(tenantId, "active");
  expect(await deliver(tenantId, "billing.subscription_started")).toBe(1);
  await sweep();
  expect(await sends(tenantId)).toHaveLength(1);

  const existing = await fixture();
  await stripeSubscription(existing.tenantId, "active", { ageDays: 90 });
  expect(
    await deliver(existing.tenantId, "billing.subscription_started"),
  ).toBe(0);
});

it("asks why after a cancellation and stops when the owner resubscribes", async () => {
  const { tenantId } = await fixture();
  await stripeSubscription(tenantId, "canceled");
  await deliver(tenantId, "billing.subscription_cancelled");
  await fastForward(tenantId);
  await sweep();
  const feedback = (await sends(tenantId)).find((row) =>
    row.id.startsWith("lifecycle:"),
  );
  expect(feedback?.body).toContain(
    `${new URL("/email/feedback", env.APP_URL).toString()}?token=`,
  );

  await stripeSubscription(tenantId, "active", {
    id: `sub_again_${tenantId}`,
    laterSeconds: 60,
  });
  await deliver(tenantId, "billing.subscription_started");
  const winBack = await db
    .prepare(
      "SELECT completed_at FROM email_enrollments WHERE tenant_id = ? AND campaign_id = 'lifecycle:win-back-v1'",
    )
    .bind(tenantId)
    .first<{ completed_at: number | null }>();
  expect(winBack?.completed_at).not.toBeNull();
});

it("adds opt-out links to the outgoing message only, and honours them", async () => {
  const { app, tenantId, email } = await fixture();
  await deliver(tenantId, "organization.created");
  await sweep();
  const { live, requests } = resend();
  await run(sendPendingEmails(db, live));
  const request = requests.find((entry) => entry.to === email);
  const stored = await db
    .prepare(
      "SELECT token FROM email_preferences WHERE tenant_id = ? AND recipient = ?",
    )
    .bind(tenantId, email)
    .first<{ token: string }>();
  assert(stored);
  const { token } = stored;
  expect(request?.text).toContain(`/unsubscribe?org=${tenantId}&token=${token}`);
  expect(request?.headers).toEqual({
    "List-Unsubscribe": `<${new URL(`/api/unsubscribe/${tenantId}/${token}`, env.APP_URL).toString()}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  });
  expect((await sends(tenantId))[0]?.body).not.toContain(token);

  await run(app.execute("unsubscribe", { tenantId, token }));
  await ageSends(tenantId);
  await fastForward(tenantId);
  await sweep();
  requests.length = 0;
  await run(sendPendingEmails(db, live));
  expect(requests.some((entry) => entry.to === email)).toBe(false);
});

it("still tells someone who unsubscribed about billing, with a link to it and none to opt out", async () => {
  const { actor, tenantId, email } = await fixture();
  await emailPreferencesFactory.insert(workerContext, connect(db), {
    tenantId,
    recipient: email,
    unsubscribedAt: Date.now(),
  });
  for (const type of ["billing.payment_failed", "feature.created"])
    await run(
      notifyEventRecipient(
        env,
        tenantId,
        { id: `${type}:${tenantId}`, type },
        { id: actor.userId, email },
      ),
    );
  const { live, requests } = resend();
  await run(sendPendingEmails(db, live, tenantId));

  expect(requests).toEqual([
    {
      to: email,
      text: `Your organization has an update: billing: payment failed.\n\n${new URL(`/billing?org=${tenantId}`, env.APP_URL).toString()}`,
    },
  ]);
});

it("forwards domain events to PostHog under the organization, attributed to its owner", async () => {
  const { actor, tenantId, email } = await fixture();
  const transport = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response("{}"));
  await run(
    captureDomainEvent(
      { ...env, POSTHOG_API_KEY: "phc_test" },
      tenantId,
      { id: "evt-1", type: "organization.created" },
      [{ id: actor.userId, email, role: "owner" }],
    ),
  );
  const body = JSON.parse(String(transport.mock.calls[0]?.[1]?.body));
  expect(body).toMatchObject({
    event: "organization.created",
    distinct_id: actor.userId,
    properties: { $insert_id: "evt-1", $groups: { organization: tenantId } },
  });
  expect(JSON.stringify(body)).not.toContain(email);
});

const queueEmail = async (
  tenantId: string,
  recipient: string,
  createdAt: number,
) => {
  const id = crypto.randomUUID();
  await db
    .prepare(
      "INSERT INTO email_sends (id, tenant_id, recipient, subject, body, status, created_at) VALUES (?, ?, ?, 'Hello', 'Body', 'pending', ?)",
    )
    .bind(id, tenantId, recipient, createdAt)
    .run();
  return id;
};
const emailStatus = (id: string) =>
  db
    .prepare("SELECT status FROM email_sends WHERE id = ?")
    .bind(id)
    .first<{ status: string }>();

it("holds pending sends when Resend is not configured, and still expires stale ones", async () => {
  const { tenantId, email } = await fixture();
  const fresh = await queueEmail(tenantId, email, Date.now());
  const stale = await queueEmail(tenantId, email, Date.now() - DAY_MS);
  const transport = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("External effects forbidden"));

  const { RESEND_API_KEY: _key, EMAIL_FROM: _from, ...base } = env;
  const result = await run(
    sendPendingEmails(db, { ...base, ENVIRONMENT: "staging" }),
  );

  expect(result.sent).toBe(0);
  expect(result.skipped).toBeGreaterThan(0);
  expect(transport).not.toHaveBeenCalled();
  expect(await emailStatus(fresh)).toEqual({ status: "pending" });
  expect(await emailStatus(stale)).toEqual({ status: "expired" });
});

it("tells Sentry of emails that expired unsent, and not their address", async () => {
  const { tenantId, email } = await fixture();
  const old = Date.now() - DAY_MS;
  const stale = [
    await queueEmail(tenantId, email, old),
    await queueEmail(tenantId, email, old),
  ];
  const sentry = testSentry();
  const transport = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response());
  const { RESEND_API_KEY: _key, EMAIL_FROM: _from, ...base } = env;
  const live = {
    ...base,
    ENVIRONMENT: "staging" as const,
    SENTRY_DSN: sentry.dsn,
  };

  await run(logging(live)(sendPendingEmails(db, live, tenantId)));

  for (const id of stale)
    expect(await emailStatus(id)).toEqual({ status: "expired" });
  expect(sentry.alerts(transport.mock.calls)).toEqual([
    {
      title: "An email could not be sent for 23 hours and was dropped",
      message: "An email could not be sent for 23 hours and was dropped",
      environment: "staging",
      tags: { emailId: expect.toBeOneOf(stale), tenantId },
    },
  ]);
  expect(JSON.stringify(transport.mock.calls)).not.toContain(email);
});

it("stops at the first email when Resend rejects the API key, and keeps every email for later", async () => {
  const { tenantId, email } = await fixture();
  const waiting = [
    await queueEmail(tenantId, email, Date.now()),
    await queueEmail(tenantId, email, Date.now()),
  ];
  const transport = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () =>
      Response.json({ message: "API key is invalid" }, { status: 401 }),
    );
  await expect(
    run(
      sendPendingEmails(
        db,
        {
          ...env,
          ENVIRONMENT: "staging",
          RESEND_API_KEY: "revoked",
          EMAIL_FROM: "sender@example.test",
        },
        tenantId,
      ),
    ),
  ).rejects.toMatchObject({
    code: "unavailable",
    message: "Resend rejected the API key",
    cause: { message: expect.stringContaining("API key is invalid") },
  });
  expect(transport).toHaveBeenCalledTimes(1);
  for (const id of waiting)
    expect(await emailStatus(id)).toEqual({ status: "pending" });
});

it("goes on after an email that was not sent, keeps it when another try makes sense, and says why", async () => {
  const { tenantId, email } = await fixture();
  const answers = [
    () => Response.json({ message: "Invalid recipient" }, { status: 422 }),
    () => new Response("upstream unavailable", { status: 503 }),
    () => {
      throw new Error("read ECONNRESET");
    },
    () => Response.json({ id: "email-fixture" }),
  ];
  const start = Date.now() - 1000;
  const ids: string[] = [];
  for (const position of answers.keys())
    ids.push(await queueEmail(tenantId, email, start + position));
  const { live } = resend();
  vi.mocked(fetch).mockImplementation(async (_url, init) => {
    const id = new Headers(init?.headers).get("idempotency-key") ?? "";
    return answers[ids.indexOf(id)]();
  });
  const errors = vi.spyOn(console, "error").mockReturnValue(undefined);
  const warnings = vi.spyOn(console, "warn").mockReturnValue(undefined);

  const result = await run(logging(live)(sendPendingEmails(db, live, tenantId)));

  expect(result).toEqual({ sent: 1, dropped: 1, skipped: 0 });
  const { results } = await db
    .prepare("SELECT status, provider_id FROM email_sends WHERE tenant_id = ? ORDER BY created_at")
    .bind(tenantId)
    .all();
  expect(results).toEqual([
    { status: "failed", provider_id: null },
    { status: "pending", provider_id: null },
    { status: "pending", provider_id: null },
    { status: "sent", provider_id: "email-fixture" },
  ]);
  expect(errors.mock.calls).toEqual([
    [expect.stringMatching(/Resend refused an email for good.*answered 422.*Invalid recipient/)],
  ]);
  expect(warnings.mock.calls).toEqual([
    [expect.stringMatching(/the next sweep tries again.*answered 503: upstream unavailable/)],
    [expect.stringMatching(/the next sweep tries again.*read ECONNRESET/)],
  ]);
});
