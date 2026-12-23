import { automations, dueAutomations } from "@domains/automation";
import { createAutomationsFactory } from "@domains/automation/testing";
import { dueEnrollments, emailPreferences, emailSends, pendingSends } from "@domains/email";
import {
  createEmailPreferencesFactory,
  createEmailSendsFactory,
} from "@domains/email/testing";
import { connect, run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { workerContext } from "@tx-agent-kit/testing";
import { expect, it } from "vitest";
import { sweepUntilDone } from "./sweep-jobs";

const MORE_THAN_A_BATCH = 60;

it("works through every batch, even one that sends nothing", async () => {
  const tenantId = crypto.randomUUID();
  const now = Date.now();
  const db = connect(env.SHARD_0);
  const email = (recipient: string, createdAt: number) =>
    db
      .insert(emailSends)
      .values(createEmailSendsFactory(workerContext, { tenantId, recipient, createdAt, status: "pending" }));

  await db.batch([
    db.insert(emailPreferences).values(
      createEmailPreferencesFactory(workerContext, {
        tenantId,
        recipient: "opted-out@example.test",
        unsubscribedAt: now,
      }),
    ),
    // The oldest go first, so the first batch has only emails to someone who opted out.
    ...Array.from({ length: MORE_THAN_A_BATCH }, () => email("opted-out@example.test", now - 1000)),
    ...Array.from({ length: 5 }, () => email("reader@example.test", now)),
    ...Array.from({ length: MORE_THAN_A_BATCH }, () =>
      db.insert(automations).values(createAutomationsFactory(workerContext, { tenantId, nextRunAt: 0 })),
    ),
  ]);
  await env.SHARD_0.batch(
    Array.from({ length: MORE_THAN_A_BATCH }, (_, index) =>
      env.SHARD_0.prepare(
        "INSERT INTO email_enrollments (id, tenant_id, campaign_id, recipient, next_step_at) VALUES (?, ?, 'deleted-campaign', ?, 0)",
      ).bind(crypto.randomUUID(), tenantId, `reader-${index}@example.test`),
    ),
  );

  const { sent } = await run(
    sweepUntilDone(env.SHARD_0, { ...env, ENABLED_MODULES: "automations" }),
  );

  const mine = (row: { readonly tenantId: string }) => row.tenantId === tenantId;
  expect(await run(pendingSends(env.SHARD_0, tenantId))).toEqual([]);
  expect((await run(dueEnrollments(env.SHARD_0, now))).filter(mine)).toEqual([]);
  expect((await run(dueAutomations(env.SHARD_0, now))).filter(mine)).toEqual([]);
  expect(sent).toBeGreaterThanOrEqual(5);
});
