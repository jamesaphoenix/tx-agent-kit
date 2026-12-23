import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { expect, it } from "vitest";
import { createTenantScenario } from "../../testing";

const addEvents = async (
  tenantId: string,
  type: string,
  count: number,
  publishedAt: number | null = null,
) => {
  const ids: string[] = Array.from({ length: count }, () => crypto.randomUUID());
  await env.SHARD_0.batch(
    ids.map((id) =>
      env.SHARD_0.prepare(
        "INSERT INTO domain_events (id, tenant_id, type, payload, created_at, published_at) VALUES (?, ?, ?, '{}', ?, ?)",
      ).bind(id, tenantId, type, Date.now(), publishedAt),
    ),
  );
  return ids;
};

it("drains every pending event, but leaves native ones to Temporal", async () => {
  const { app, actor, organization } = await run(
    createTenantScenario(env, { email: `${crypto.randomUUID()}@example.test` }),
  );
  const native = await addEvents(organization.id, "native.requested", 120);
  // This type sends no notices, which keeps the test short.
  await addEvents(organization.id, "lifecycle.activated", 120);

  await run(app.execute("drainJobs", { tenantId: organization.id }, actor));

  const left = await env.SHARD_0.prepare(
    "SELECT id FROM domain_events WHERE tenant_id = ? AND published_at IS NULL",
  )
    .bind(organization.id)
    .all<{ id: string }>();
  expect(left.results.map(({ id }) => id).sort()).toEqual(native.sort());
});

it.each([
  { isNull: true, found: "pending" },
  { isNull: false, found: "published" },
])("lists only the $found events", async ({ isNull, found }) => {
  const { app, actor, organization } = await run(
    createTenantScenario(env, { email: `${crypto.randomUUID()}@example.test` }),
  );
  await addEvents(organization.id, "test.pending", 1);
  await addEvents(organization.id, "test.published", 1, Date.now());

  const page = await run(
    app.execute(
      "listJobs",
      {
        tenantId: organization.id,
        filters: { type: { startsWith: "test." }, publishedAt: { isNull } },
      },
      actor,
    ),
  );

  expect(page.items.map((event) => event.type)).toEqual([`test.${found}`]);
});
