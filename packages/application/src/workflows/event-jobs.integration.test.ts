import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { expect, it } from "vitest";
import { createApplication } from "../application";
import { eventRecipients } from "./event-jobs";

const fixture = async () => {
  const app = createApplication(env);
  const login = await app.auth.api.signUpEmail({
    body: {
      name: "Owner",
      email: `${crypto.randomUUID()}@example.test`,
      password: "event-jobs-password-123",
    },
  });
  const { id: tenantId } = await run(
    app.execute(
      "createOrganization",
      { name: "Notices", slug: crypto.randomUUID() },
      {
        userId: login.user.id,
        headers: new Headers({ authorization: `Bearer ${login.token}` }),
      },
    ),
  );
  /** Add this many people with one role and return their user IDs. */
  const add = async (role: string, count: number) => {
    const people = Array.from({ length: count }, () => crypto.randomUUID());
    await env.CONTROL_DB.batch(
      people.flatMap((id) => [
        env.CONTROL_DB.prepare(
          `INSERT INTO "user" (id, name, email) VALUES (?, 'Member', ?)`,
        ).bind(id, `${id}@example.test`),
        env.CONTROL_DB.prepare(
          "INSERT INTO member (id, organization_id, user_id, role, created_at) SELECT ?, id, ?, ?, created_at FROM organization WHERE id = ?",
        ).bind(id, id, role, tenantId),
      ]),
    );
    return people;
  };
  const recipients = async (type: string) =>
    (await run(eventRecipients(env, tenantId, { type, featureId: null }))).map(
      (recipient) => recipient.id,
    );
  return { ownerId: login.user.id, add, recipients };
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

it("tells ordinary members about other news", async () => {
  const { ownerId, add, recipients } = await fixture();
  const members = await add("member", 2);
  expect((await recipients("feature.created")).sort()).toEqual(
    [ownerId, ...members].sort(),
  );
});
