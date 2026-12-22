import { Automations } from "@domains/automation";
import { Campaigns } from "@domains/email";
import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect, Layer } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { createApplication } from "../application";
import { inTenant } from "../platform/context";

afterEach(() => {
  vi.restoreAllMocks();
});

const signUp = async () => {
  const app = createApplication(env);
  const login = await app.auth.api.signUpEmail({
    body: {
      email: `${crypto.randomUUID()}@example.test`,
      name: "Deletion",
      password: "deletion-test-password-123",
    },
  });
  const actor = {
    userId: login.user.id,
    headers: new Headers({ authorization: `Bearer ${login.token}` }),
  };
  return {
    app,
    actor,
    remove: (tenantId: string) =>
      run(app.execute("deleteOrganization", { tenantId }, actor)),
    exists: async (id: string) =>
      (await run(app.execute("listOrganizations", {}, actor))).items.some(
        (organization) => organization.id === id,
      ),
  };
};

/** An organization with everything on that can cost money or send email. */
const fixture = async () => {
  const { app, actor, remove, exists } = await signUp();
  const { id } = await run(
    app.execute(
      "createOrganization",
      { name: "Deletion", slug: crypto.randomUUID() },
      actor,
    ),
  );
  await env.CONTROL_DB.prepare(
    "INSERT INTO billing_preferences (tenant_id, enabled, threshold, monthly_limit_cents) VALUES (?, TRUE, 10, 1000)",
  )
    .bind(id)
    .run();
  await run(
    inTenant(
      env,
      id,
      Effect.gen(function* () {
        const automations = yield* Automations;
        const campaigns = yield* Campaigns;
        yield* automations.create({
          name: "Daily",
          action: "notification",
          intervalMs: 24 * 60 * 60_000,
        });
        const campaign = yield* campaigns.create({
          name: "Welcome",
          trigger: "campaign.fixture",
          steps: [{ delayMs: 0, subject: "One", body: "First" }],
        });
        yield* campaigns.enroll(campaign.id, "reader@example.test");
      }),
      Layer.mergeAll(Automations.Live, Campaigns.Live),
    ),
  );
  return { id, app, remove: () => remove(id), exists: () => exists(id) };
};

/** How many of each are still on. */
const running = async (id: string) => {
  const count = async (database: typeof env.CONTROL_DB, query: string) =>
    (
      await database
        .prepare(`SELECT COUNT(*) AS running FROM ${query} AND tenant_id = ?`)
        .bind(id)
        .first<{ running: number }>()
    )?.running;
  return {
    topups: await count(env.CONTROL_DB, "billing_preferences WHERE enabled = TRUE"),
    automations: await count(env.SHARD_0, "automations WHERE enabled = TRUE"),
    campaigns: await count(env.SHARD_0, "email_campaigns WHERE cancelled_at IS NULL"),
    recipients: await count(env.SHARD_0, "email_enrollments WHERE completed_at IS NULL"),
  };
};
const allOn = { topups: 1, automations: 1, campaigns: 1, recipients: 1 };
const allOff = { topups: 0, automations: 0, campaigns: 0, recipients: 0 };

const subscribe = (id: string, status: string) =>
  env.CONTROL_DB.prepare(
    "INSERT INTO subscriptions (tenant_id, stripe_customer_id, stripe_subscription_id, status, updated_at) VALUES (?, ?, ?, ?, 0)",
  )
    .bind(id, `cus_${id}`, `sub_${id}`, status)
    .run();

it("turns off top-ups, automations and campaigns of a deleted organization only", async () => {
  const [deleted, neighbour] = [await fixture(), await fixture()];
  expect(await running(deleted.id)).toEqual(allOn);
  await deleted.remove();
  expect(await deleted.exists()).toBe(false);
  expect(await running(deleted.id)).toEqual(allOff);
  expect(await running(neighbour.id)).toEqual(allOn);
});

it("keeps the organization when deletion stops halfway, so the owner can try again", async () => {
  const { id, app, remove, exists } = await fixture();
  vi.spyOn(app.auth.api, "deleteOrganization").mockRejectedValueOnce(
    new Error("connection lost"),
  );
  await expect(remove()).rejects.toThrow();
  expect(await exists()).toBe(true);
  expect(await running(id)).toEqual(allOff);

  await remove();
  expect(await exists()).toBe(false);
});

it.each(["active", "past_due", "incomplete"])(
  "changes nothing while a subscription is %s",
  async (status) => {
    const { id, remove, exists } = await fixture();
    await subscribe(id, status);
    await expect(remove()).rejects.toMatchObject({ code: "conflict" });
    expect(await exists()).toBe(true);
    expect(await running(id)).toEqual(allOn);
  },
);

it("deletes an organization whose only subscription expired unpaid", async () => {
  const { id, remove, exists } = await fixture();
  await subscribe(id, "incomplete_expired");
  await remove();
  expect(await exists()).toBe(false);
});

it("deletes an organization that never got its database", async () => {
  const { app, actor, remove, exists } = await signUp();
  const { id } = await app.auth.api.createOrganization({
    headers: actor.headers,
    body: { name: "Halfway", slug: crypto.randomUUID() },
  });
  await remove(id);
  expect(await exists(id)).toBe(false);
});
