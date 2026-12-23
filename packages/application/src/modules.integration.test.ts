import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { assert, expect, it, vi } from "vitest";
import { createApplication } from "./application";
import { addMembers } from "./testing";
import { sweepAutomations } from "./workflows/automation-jobs";
import { sendPendingEmails, sweepCampaigns } from "./workflows/email-jobs";
import { enrollEventCampaigns } from "./workflows/event-jobs";
const fixture = async () => {
  // The space is on purpose: every reader of this setting has to accept it.
  const enabled = { ...env, ENABLED_MODULES: "campaigns, automations" },
    app = createApplication(enabled);
  const signup = await app.auth.api.signUpEmail({
    body: {
      name: "Modules",
      email: crypto.randomUUID() + "@example.test",
      password: "modules-password-123",
    },
  });
  const actor = {
    userId: signup.user.id,
    headers: new Headers({ authorization: "Bearer " + signup.token }),
  };
  const org = await run(
    app.execute(
      "createOrganization",
      { name: "Modules", slug: crypto.randomUUID() },
      actor,
    ),
  );
  return { app, actor, org, email: signup.user.email, enabled };
};
it("enrolls matching event campaigns once, suppresses unsubscribed email and keeps local sends off providers", async () => {
  const { app, actor, org, email, enabled } = await fixture(),
    foreign = await fixture();
  const campaign = await run(
    app.execute(
      "createCampaign",
      {
        tenantId: org.id,
        name: "Welcome",
        trigger: "organization.created",
        steps: [{ delayMs: 0, subject: "Welcome", body: "Start here" }],
      },
      actor,
    ),
  );
  expect(
    await run(
      enrollEventCampaigns(env, org.id, { type: "organization.created" }, [
        { email },
      ]),
    ),
  ).toEqual({ enrolled: 0 });
  expect(
    await run(
      enrollEventCampaigns(enabled, org.id, { type: "organization.created" }, [
        { email },
      ]),
    ),
  ).toEqual({ enrolled: 1 });
  expect(
    await run(
      enrollEventCampaigns(enabled, org.id, { type: "organization.created" }, [
        { email },
      ]),
    ),
  ).toEqual({ enrolled: 0 });
  expect(
    await run(
      enrollEventCampaigns(
        enabled,
        foreign.org.id,
        { type: "organization.created" },
        [{ email }],
      ),
    ),
  ).toEqual({ enrolled: 0 });
  await run(sweepCampaigns(env.SHARD_0, enabled));
  const sends = await env.SHARD_0.prepare(
    "SELECT id,status FROM email_sends WHERE tenant_id = ?",
  )
    .bind(org.id)
    .all<{
      id: string;
      status: string;
    }>();
  expect(sends.results).toHaveLength(1);
  await run(
    app.execute(
      "setEmailPreferences",
      { tenantId: org.id, subscribed: false },
      actor,
    ),
  );
  const previewId = crypto.randomUUID();
  await env.SHARD_0.prepare(
    "INSERT INTO email_sends (id,tenant_id,recipient,subject,body,status,created_at) VALUES (?,?,?,?,?,'pending',?)",
  )
    .bind(
      previewId,
      org.id,
      foreign.email,
      "Preview",
      "Local preview",
      Date.now(),
    )
    .run();
  const transport = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("External effects forbidden"));
  try {
    await run(sendPendingEmails(env.SHARD_0, enabled));
    expect(transport).not.toHaveBeenCalled();
  } finally {
    transport.mockRestore();
  }
  expect(
    await env.SHARD_0.prepare("SELECT status FROM email_sends WHERE id = ?")
      .bind(sends.results[0].id)
      .first(),
  ).toMatchObject({ status: "suppressed" });
  expect(
    await env.SHARD_0.prepare(
      "SELECT status,provider_id FROM email_sends WHERE id = ?",
    )
      .bind(previewId)
      .first(),
  ).toMatchObject({ status: "sent", provider_id: "local-preview" });
  await run(
    app.execute("cancelCampaign", { tenantId: org.id, id: campaign.id }, actor),
  );
});
it("runs due automations idempotently and honors pause and module defaults", async () => {
  const { app, actor, org, enabled } = await fixture();
  await run(addMembers(env.CONTROL_DB, org.id, "member", 120));
  const automation = await run(
    app.execute(
      "createAutomation",
      {
        tenantId: org.id,
        name: "Weekly reminder",
        action: "notification",
        intervalMs: 60000,
      },
      actor,
    ),
  );
  await env.SHARD_0.prepare(
    "UPDATE automations SET next_run_at = ? WHERE tenant_id = ? AND id = ?",
  )
    .bind(Date.now() - 1, org.id, automation.id)
    .run();
  expect(await run(sweepAutomations(env.SHARD_0, env))).toEqual({ ran: 0 });
  await run(sweepAutomations(env.SHARD_0, enabled));
  await run(sweepAutomations(env.SHARD_0, enabled));
  const notices = await env.SHARD_0.prepare(
    "SELECT DISTINCT user_id FROM notifications WHERE tenant_id = ? AND title = 'Weekly reminder'",
  )
    .bind(org.id)
    .all();
  expect(notices.results).toHaveLength(121);
  expect(
    (
      await run(
        app.execute(
          "automationHistory",
          { tenantId: org.id, id: automation.id },
          actor,
        ),
      )
    ).items,
  ).toHaveLength(1);
  await run(
    app.execute(
      "pauseAutomation",
      { tenantId: org.id, id: automation.id, enabled: false },
      actor,
    ),
  );
  await env.SHARD_0.prepare(
    "UPDATE automations SET next_run_at = 0 WHERE tenant_id = ? AND id = ?",
  )
    .bind(org.id, automation.id)
    .run();
  await run(sweepAutomations(env.SHARD_0, enabled));
  expect(
    (
      await run(
        app.execute(
          "automationHistory",
          { tenantId: org.id, id: automation.id },
          actor,
        ),
      )
    ).items,
  ).toHaveLength(1);
});
it("cancels, pauses, reads and unsubscribes as often as asked, but only what exists", async () => {
  const { app, actor, org } = await fixture();
  const tenantId = org.id;
  const campaign = await run(
    app.execute(
      "createCampaign",
      {
        tenantId,
        name: "Welcome",
        trigger: "organization.created",
        steps: [{ delayMs: 0, subject: "Welcome", body: "Start here" }],
      },
      actor,
    ),
  );
  const automation = await run(
    app.execute(
      "createAutomation",
      { tenantId, name: "Reminder", action: "notification", intervalMs: 60000 },
      actor,
    ),
  );
  const notificationId = crypto.randomUUID();
  await env.SHARD_0.prepare(
    "INSERT INTO notifications (id, tenant_id, user_id, title, created_at) VALUES (?, ?, ?, 'Note', ?)",
  )
    .bind(notificationId, tenantId, actor.userId, Date.now())
    .run();
  await run(
    app.execute("setEmailPreferences", { tenantId, subscribed: true }, actor),
  );
  const preference = await env.SHARD_0.prepare(
    "SELECT token FROM email_preferences WHERE tenant_id = ?",
  )
    .bind(tenantId)
    .first<{ token: string }>();
  assert.exists(preference);

  const cancel = (id: string) =>
    app.execute("cancelCampaign", { tenantId, id }, actor);
  const pause = (id: string) =>
    app.execute("pauseAutomation", { tenantId, id, enabled: false }, actor);
  const read = (id: string) =>
    app.execute("readNotification", { tenantId, id, read: true }, actor);
  const unsubscribe = (token: string) =>
    app.execute("unsubscribe", { tenantId, token });
  for (const [request, id] of [
    [cancel, campaign.id],
    [pause, automation.id],
    [read, notificationId],
    [unsubscribe, preference.token],
  ] as const) {
    await expect(
      run(request("no-such-id")),
      request.name,
    ).rejects.toMatchObject({ code: "not_found" });
    expect(await run(request(id))).toEqual({ ok: true });
    expect(await run(request(id))).toEqual({ ok: true });
  }
});

it("expires >23h pending emails, marks 4xx Resend failures failed, and continues batch on transient errors", async () => {
  const { org, enabled } = await fixture();
  const now = Date.now();
  const expiredId = `email-expired-${crypto.randomUUID()}`;
  const invalidId = `email-422-${crypto.randomUUID()}`;
  const retryableId = `email-503-${crypto.randomUUID()}`;
  const networkErrId = `email-net-${crypto.randomUUID()}`;
  const healthyId = `email-ok-${crypto.randomUUID()}`;

  await env.SHARD_0.batch([
    env.SHARD_0.prepare(
      "INSERT INTO email_sends (id,tenant_id,recipient,subject,body,status,created_at) VALUES (?,?,?,?,?,'pending',?)",
    ).bind(
      expiredId,
      org.id,
      "expired@example.test",
      "Expired",
      "Too old",
      now - 24 * 60 * 60 * 1000,
    ),
    env.SHARD_0.prepare(
      "INSERT INTO email_sends (id,tenant_id,recipient,subject,body,status,created_at) VALUES (?,?,?,?,?,'pending',?)",
    ).bind(
      invalidId,
      org.id,
      "bad-recipient@example.test",
      "Bad",
      "Invalid recipient",
      now - 4_000,
    ),
    env.SHARD_0.prepare(
      "INSERT INTO email_sends (id,tenant_id,recipient,subject,body,status,created_at) VALUES (?,?,?,?,?,'pending',?)",
    ).bind(
      retryableId,
      org.id,
      "retry@example.test",
      "Transient",
      "503 error",
      now - 3_000,
    ),
    env.SHARD_0.prepare(
      "INSERT INTO email_sends (id,tenant_id,recipient,subject,body,status,created_at) VALUES (?,?,?,?,?,'pending',?)",
    ).bind(
      networkErrId,
      org.id,
      "network@example.test",
      "Network",
      "Network glitch",
      now - 2_000,
    ),
    env.SHARD_0.prepare(
      "INSERT INTO email_sends (id,tenant_id,recipient,subject,body,status,created_at) VALUES (?,?,?,?,?,'pending',?)",
    ).bind(
      healthyId,
      org.id,
      "healthy@example.test",
      "Healthy",
      "Should deliver",
      now - 1_000,
    ),
  ]);

  const seenIdempotencyKeys: string[] = [];
  const transport = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (_url, init) => {
      const headers = new Headers(init?.headers);
      const key = headers.get("Idempotency-Key") ?? "";
      seenIdempotencyKeys.push(key);
      if (key === invalidId) {
        return new Response(JSON.stringify({ message: "Invalid recipient" }), {
          status: 422,
          headers: { "content-type": "application/json" },
        });
      }
      if (key === retryableId) {
        return new Response("upstream unavailable", { status: 503 });
      }
      if (key === networkErrId) {
        return Promise.reject(new Error("ECONNRESET"));
      }
      return new Response(JSON.stringify({ id: "re_ok_123" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

  try {
    const result = await run(
      sendPendingEmails(
        env.SHARD_0,
        {
          ...enabled,
          RESEND_API_KEY: "re_test_key",
          EMAIL_FROM: "noreply@example.test",
        },
        org.id,
      ),
    );
    expect(result).toEqual({ sent: 1, dropped: 2, skipped: 0 });
    expect(seenIdempotencyKeys).not.toContain(expiredId);
    expect(seenIdempotencyKeys).toEqual([
      invalidId,
      retryableId,
      networkErrId,
      healthyId,
    ]);
  } finally {
    transport.mockRestore();
  }

  const readStatus = async (id: string) =>
    env.SHARD_0.prepare(
      "SELECT status, provider_id FROM email_sends WHERE id = ? AND tenant_id = ?",
    )
      .bind(id, org.id)
      .first<{ status: string; provider_id: string | null }>();

  expect(await readStatus(expiredId)).toEqual({
    status: "expired",
    provider_id: null,
  });
  expect(await readStatus(invalidId)).toEqual({
    status: "failed",
    provider_id: null,
  });
  expect(await readStatus(retryableId)).toEqual({
    status: "pending",
    provider_id: null,
  });
  expect(await readStatus(networkErrId)).toEqual({
    status: "pending",
    provider_id: null,
  });
  expect(await readStatus(healthyId)).toEqual({
    status: "sent",
    provider_id: "re_ok_123",
  });
});
