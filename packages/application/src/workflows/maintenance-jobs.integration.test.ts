import {
  domainEventsFactory,
  eventDeliveriesFactory,
} from "@domains/outbox/testing";
import { env } from "@tx-agent-kit/runtime/testing";
import { connect, run } from "@tx-agent-kit/runtime";
import { workerContext } from "@tx-agent-kit/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import { pruneTransientRecords, recordOutboxProgress } from "./maintenance-jobs";

const MINUTE = 60_000;
const now = 1_800_000_000_000;
const minutesBehind = async () =>
  (now - (await run(recordOutboxProgress([env.SHARD_0], now)))) / MINUTE;

const addEvent = async (
  ageMinutes: number,
  options: {
    type?: string;
    published?: boolean;
    delivery?: { status: "pending" | "dead"; dueMinutesAgo: number };
  } = {},
) => {
  const id = crypto.randomUUID();
  await env.SHARD_0.prepare(
    "INSERT INTO domain_events (id, tenant_id, type, payload, created_at, published_at) VALUES (?, 'tenant', ?, '{}', ?, ?)",
  )
    .bind(
      id,
      options.type ?? "feature.created",
      now - ageMinutes * MINUTE,
      options.published ? now : null,
    )
    .run();
  if (options.delivery)
    await env.SHARD_0.prepare(
      "INSERT INTO event_deliveries (id, tenant_id, event_id, consumer, status, attempts, next_attempt_at) VALUES (?, 'tenant', ?, 'worker', ?, 1, ?)",
    )
      .bind(
        `tenant:worker:${id}`,
        id,
        options.delivery.status,
        now - options.delivery.dueMinutesAgo * MINUTE,
      )
      .run();
};

/** Test files share one database and run one after another. */
const clearEvents = async () => {
  await env.SHARD_0.prepare("DELETE FROM event_deliveries").run();
  await env.SHARD_0.prepare("DELETE FROM domain_events").run();
};
beforeEach(clearEvents);
afterEach(clearEvents);

it("is up to date while the product is idle", async () => {
  expect(await minutesBehind()).toBe(0);
});

it("is up to date when every event is delivered, given up on, waiting for its next try or for Temporal", async () => {
  await addEvent(60, { published: true });
  await addEvent(60, { delivery: { status: "dead", dueMinutesAgo: 30 } });
  await addEvent(60, { delivery: { status: "pending", dueMinutesAgo: -5 } });
  await addEvent(60, { type: "native.requested" });
  expect(await minutesBehind()).toBe(0);
});

it("is as far behind as the longest wait for the worker", async () => {
  await addEvent(60, { delivery: { status: "pending", dueMinutesAgo: 3 } });
  expect(await minutesBehind()).toBe(3);
  await addEvent(12);
  expect(await minutesBehind()).toBe(12);
  await addEvent(20, { type: "native.job.created" });
  expect(await minutesBehind()).toBe(20);
});

it("deletes an event a month after its delivery, and keeps one that still waits or was given up", async () => {
  const db = connect(env.SHARD_0);
  const tenantId = crypto.randomUUID();
  const monthAgo = Date.now() - 31 * 24 * 3_600_000;
  const add = async (
    status: "pending" | "accepted" | "dead",
    deliveredAt: number | null,
  ) => {
    const event = await domainEventsFactory.insert(workerContext, db, {
      tenantId,
      createdAt: monthAgo,
      publishedAt: deliveredAt,
    });
    await eventDeliveriesFactory.insert(workerContext, db, {
      tenantId,
      eventId: event.id,
      status,
      acceptedAt: deliveredAt,
    });
    return event.id;
  };
  await add("accepted", monthAgo);
  const kept = [
    await add("accepted", Date.now()),
    await add("pending", null),
    await add("dead", null),
  ].sort();

  await run(pruneTransientRecords(env.SHARD_0));

  const { results: events } = await env.SHARD_0.prepare(
    "SELECT id FROM domain_events WHERE tenant_id = ? ORDER BY id",
  )
    .bind(tenantId)
    .all<{ id: string }>();
  expect(events.map(({ id }) => id)).toEqual(kept);
  const { results: deliveries } = await env.SHARD_0.prepare(
    "SELECT event_id FROM event_deliveries WHERE tenant_id = ? ORDER BY event_id",
  )
    .bind(tenantId)
    .all<{ event_id: string }>();
  expect(deliveries.map(({ event_id }) => event_id)).toEqual(kept);
});
