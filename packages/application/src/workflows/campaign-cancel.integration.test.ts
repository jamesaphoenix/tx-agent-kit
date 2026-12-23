import { Campaigns } from "@domains/email";
import { connect, run, type DomainError } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import type { Effect } from "effect";
import { beforeEach, expect, it, vi } from "vitest";
import { createApplication } from "../application";
import { inTenant } from "../platform/context";
import { sweepCampaigns } from "./email-jobs";
import { sweepUntilDone } from "./sweep-jobs";

const db = env.SHARD_0;

// Other test files leave due work in this database, and one sweep only takes the oldest 50.
beforeEach(() => run(sweepUntilDone(db, env)));

const steps = [
  { delayMs: 0, subject: "One", body: "First" },
  { delayMs: 0, subject: "Two", body: "Second" },
];

const fixture = async () => {
  const app = createApplication(env);
  const login = await app.auth.api.signUpEmail({
    body: {
      name: "Campaigns",
      email: `${crypto.randomUUID()}@example.test`,
      password: "campaign-test-password-123",
    },
  });
  const { id: tenantId } = await run(
    app.execute(
      "createOrganization",
      { name: "Campaigns", slug: crypto.randomUUID() },
      {
        userId: login.user.id,
        headers: new Headers({ authorization: `Bearer ${login.token}` }),
      },
    ),
  );
  const campaigns = <A>(
    use: (service: Campaigns["Service"]) => Effect.Effect<A, DomainError>,
  ) => run(inTenant(env, tenantId, Campaigns.use(use), Campaigns.Live));
  const { id } = await campaigns((s) =>
    s.create({ name: "Welcome", trigger: "campaign.fixture", steps }),
  );
  const enrollment = () =>
    db
      .prepare(
        "SELECT step, completed_at FROM email_enrollments WHERE tenant_id = ? AND campaign_id = ?",
      )
      .bind(tenantId, id)
      .first<{ step: number; completed_at: number | null }>();
  const sends = async () =>
    (
      await db
        .prepare(
          "SELECT id FROM email_sends WHERE tenant_id = ? AND subject IN ('One', 'Two')",
        )
        .bind(tenantId)
        .all<{ id: string }>()
    ).results.length;
  return { id, campaigns, enrollment, sends };
};

it("stops enrolling recipients once a campaign is cancelled", async () => {
  const { id, campaigns, enrollment } = await fixture();
  await campaigns((s) => s.cancel(id));

  expect(
    await campaigns((s) =>
      s.enrollForTrigger("campaign.fixture", [
        { email: "reader@example.test" },
      ]),
    ),
  ).toBe(0);
  await expect(
    campaigns((s) => s.enroll(id, "reader@example.test")),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(await enrollment()).toBeNull();
});

it("does not resume or send for an enrollment cancelled while the sweep runs", async () => {
  // The sweep covers the whole database, so another tenant's due enrollment may be written first.
  const other = await fixture();
  await other.campaigns((s) => s.enroll(other.id, "other@example.test"));
  const { id, campaigns, enrollment, sends } = await fixture();
  await campaigns((s) => s.enroll(id, "reader@example.test"));

  // Cancel between the sweep's read and its write, as a concurrent request would.
  const client = connect(db);
  const batch = client.batch.bind(client);
  vi.spyOn(client, "batch").mockImplementationOnce(async (queries) => {
    await campaigns((s) => s.cancel(id));
    return batch(queries);
  });
  await run(sweepCampaigns(db, env));
  expect(client.batch).toHaveBeenCalled();

  expect((await enrollment())?.completed_at).toEqual(expect.any(Number));
  expect(await sends()).toBe(0);
});

it("still queues each step and completes an active enrollment", async () => {
  const { id, campaigns, enrollment, sends } = await fixture();
  await campaigns((s) => s.enroll(id, "reader@example.test"));

  await run(sweepCampaigns(db, env));
  expect(await enrollment()).toEqual({ step: 1, completed_at: null });
  await run(sweepCampaigns(db, env));

  expect((await enrollment())?.completed_at).toEqual(expect.any(Number));
  expect(await sends()).toBe(2);
});
