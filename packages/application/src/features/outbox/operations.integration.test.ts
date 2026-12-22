import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { expect, it } from "vitest";
import { createTenantScenario } from "../../testing";

it("drains every pending event, but leaves native ones to Temporal", async () => {
  const { app, actor, organization } = await run(
    createTenantScenario(env, { email: `${crypto.randomUUID()}@example.test` }),
  );
  const add = async (type: string, count: number) => {
    const ids: string[] = Array.from({ length: count }, () => crypto.randomUUID());
    await env.SHARD_0.batch(
      ids.map((id) =>
        env.SHARD_0.prepare(
          "INSERT INTO domain_events (id, tenant_id, type, payload, created_at) VALUES (?, ?, ?, '{}', ?)",
        ).bind(id, organization.id, type, Date.now()),
      ),
    );
    return ids;
  };
  const native = await add("native.requested", 120);
  // This type sends no notices, which keeps the test short.
  await add("lifecycle.activated", 120);

  await run(app.execute("drainJobs", { tenantId: organization.id }, actor));

  const left = await env.SHARD_0.prepare(
    "SELECT id FROM domain_events WHERE tenant_id = ? AND published_at IS NULL",
  )
    .bind(organization.id)
    .all<{ id: string }>();
  expect(left.results.map(({ id }) => id).sort()).toEqual(native.sort());
});
