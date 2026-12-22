import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { expect, it } from "vitest";
import { createTenantScenario } from "../../testing";

it("counts every unread notification, not only the ones on a page", async () => {
  const { app, actor, organization } = await run(
    createTenantScenario(env, { email: `${crypto.randomUUID()}@example.test` }),
  );
  const ids = Array.from({ length: 30 }, () => crypto.randomUUID());
  await env.SHARD_0.batch(
    ids.map((id) =>
      env.SHARD_0.prepare(
        "INSERT INTO notifications (id, tenant_id, user_id, title, created_at) VALUES (?, ?, ?, 'Note', ?)",
      ).bind(id, organization.id, actor.userId, Date.now()),
    ),
  );
  await run(
    app.execute("readNotification", { tenantId: organization.id, id: ids[0], read: true }, actor),
  );

  const page = await run(
    app.execute(
      "listNotifications",
      {
        tenantId: organization.id,
        limit: 1,
        includeTotal: true,
        filters: { readAt: { isNull: true } },
      },
      actor,
    ),
  );

  expect(page).toMatchObject({ items: [{ readAt: null }], total: 29 });
});
