import { run, type JsonObject } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { createApplication } from "../application";
import { addMembers } from "../testing";
import { enrollEventCampaigns, eventRecipients } from "./event-jobs";

const modules = { ...env, ENABLED_MODULES: "campaigns" };

const fixture = async () => {
  const app = createApplication(modules);
  const login = await app.auth.api.signUpEmail({
    body: {
      name: "Owner",
      email: `${crypto.randomUUID()}@example.test`,
      password: "event-jobs-password-123",
    },
  });
  const actor = {
    userId: login.user.id,
    headers: new Headers({ authorization: `Bearer ${login.token}` }),
  };
  const { id: tenantId } = await run(
    app.execute(
      "createOrganization",
      { name: "Notices", slug: crypto.randomUUID() },
      actor,
    ),
  );
  const add = (role: string, count: number) =>
    run(addMembers(env.CONTROL_DB, tenantId, role, count));
  const recipients = async (type: string, payload: JsonObject = {}) =>
    (await run(eventRecipients(env, tenantId, { type, payload }))).map(
      (recipient) => recipient.id,
    );
  return { app, actor, tenantId, ownerId: login.user.id, add, recipients };
};

it("tells every owner and administrator of a large organization about billing, and nobody else", async () => {
  const { ownerId, add, recipients } = await fixture();
  await add("member", 120);
  const managers = [
    ownerId,
    ...(await add("admin", 120)),
    ...(await add("owner,admin", 1)),
    ...(await add("member,admin", 1)),
  ];
  expect((await recipients("billing.payment_failed")).sort()).toEqual(
    managers.sort(),
  );
});

it("tells every member of a large organization about other news", async () => {
  const { ownerId, add, recipients } = await fixture();
  const members = await add("member", 120);
  expect((await recipients("feature.created")).sort()).toEqual(
    [ownerId, ...members].sort(),
  );
});

it("tells every voter about the new status of a feature, and nobody else", async () => {
  const { tenantId, add, recipients } = await fixture();
  await add("member", 1);
  const voters = await add("member", 120);
  const featureId = crypto.randomUUID();
  await env.SHARD_0.batch(
    voters.map((userId) =>
      env.SHARD_0.prepare(
        "INSERT INTO feature_votes (id, tenant_id, feature_id, user_id, created_at) VALUES (?, ?, ?, ?, 0)",
      ).bind(crypto.randomUUID(), tenantId, featureId, userId),
    ),
  );
  expect((await recipients("feature.status_changed", { featureId })).sort()).toEqual(
    voters.sort(),
  );
});

it("enrolls every recipient in every campaign an event starts", async () => {
  const { app, actor, tenantId } = await fixture();
  const create = (count: number) =>
    run(
      Effect.forEach(Array.from({ length: count }), () =>
        app.execute(
          "createCampaign",
          {
            tenantId,
            name: "Welcome",
            trigger: "feature.created",
            // Not due yet, so these stay out of the sweep that other tests share.
            steps: [{ delayMs: 86_400_000, subject: "Welcome", body: "Start here" }],
          },
          actor,
        ),
      ),
    );
  const enroll = (count: number) =>
    run(
      enrollEventCampaigns(
        modules,
        tenantId,
        { type: "feature.created" },
        Array.from({ length: count }, () => ({ email: `${crypto.randomUUID()}@example.test` })),
      ),
    );
  await create(1);
  expect(await enroll(120)).toEqual({ enrolled: 120 });
  await create(20);
  expect(await enroll(1)).toEqual({ enrolled: 21 });
});
