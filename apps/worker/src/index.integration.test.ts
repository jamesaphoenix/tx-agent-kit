import { closeTelemetry } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { TEST_SENTRY_DSN, sentryReports } from "@tx-agent-kit/testing";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { drainPendingEvents, startBackgroundWorker } from "./index";

const DAY = 24 * 60 * 60 * 1000;
const silent = () => {};
const oneShard = () => ({ ...env, SHARD_1: env.SHARD_0 });

/** Test files share one database and run one after another. */
const clearEvents = async () => {
  await env.SHARD_0.prepare("DELETE FROM event_deliveries").run();
  await env.SHARD_0.prepare("DELETE FROM domain_events").run();
};
beforeEach(clearEvents);

/** Resend and Sentry accept everything, and Stripe refuses every call. */
const refuseStripe = () =>
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
    String(url).startsWith("https://api.stripe.com/")
      ? Response.json(
          { error: { type: "invalid_request_error", message: "Refused" } },
          { status: 401 },
        )
      : Response.json({ id: "accepted" }),
  );

afterEach(async () => {
  vi.restoreAllMocks();
  await clearEvents();
});

it("sends email when another sweep fails, and reports that sweep once, on its fifth failed run in a row", async () => {
  const fetch = refuseStripe();
  const emailId = crypto.randomUUID();
  await env.SHARD_0.prepare(
    "INSERT INTO email_sends (id, tenant_id, recipient, subject, body, status, created_at) VALUES (?, 'sweep-tenant', 'person@example.test', 'Hello', 'Body', 'pending', ?)",
  )
    .bind(emailId, Date.now())
    .run();
  const worker = await startBackgroundWorker({
    env: {
      ...oneShard(),
      ENVIRONMENT: "staging",
      RESEND_API_KEY: "test-resend-key",
      EMAIL_FROM: "sender@example.test",
      STRIPE_SECRET_KEY: "test-stripe-key",
      STRIPE_TOPUP_PRICE_ID: "price_test",
      STRIPE_TOPUP_CREDITS: "100",
      SENTRY_DSN: TEST_SENTRY_DSN,
    },
    enableListen: false,
    enableTemporal: false,
    pollIntervalMs: 0,
    maintenanceIntervalMs: 0,
    drain: async () => ({ processed: 0, failed: 0 }),
    log: silent,
  });
  const runs = async (count: number) => {
    for (let run = 0; run < count; run++)
      expect(await worker.runMaintenanceNow()).toMatchObject({ errors: 1 });
    return sentryReports(fetch.mock.calls);
  };
  try {
    expect(await runs(1)).toEqual([]);
    expect(
      await env.SHARD_0.prepare("SELECT status FROM email_sends WHERE id = ?")
        .bind(emailId)
        .first(),
    ).toEqual({ status: "sent" });
    expect(await runs(3)).toEqual([]);
    expect(await runs(2)).toEqual([
      {
        type: "WorkerStepFailed",
        value: "sweepRecharge failed five times in a row",
        environment: "staging",
        tags: { step: "sweepRecharge", code: "unauthorized" },
      },
    ]);
  } finally {
    await worker.close();
  }
});

it("reports an event that failed for five days once, and not one that will be tried again", async () => {
  const fetch = refuseStripe();
  for (const age of [6 * DAY, DAY])
    await env.SHARD_0.prepare(
      "INSERT INTO domain_events (id, tenant_id, type, payload, created_at) VALUES (?, 'missing-tenant', 'feature.created', '{}', ?)",
    )
      .bind(crypto.randomUUID(), Date.now() - age)
      .run();
  const drain = () =>
    drainPendingEvents(
      { ...oneShard(), SENTRY_DSN: TEST_SENTRY_DSN },
      { log: silent },
    );
  expect(await drain()).toMatchObject({ failed: 2 });
  expect(await drain()).toMatchObject({ failed: 0 });
  expect(sentryReports(fetch.mock.calls)).toEqual([
    {
      type: "EventDeliveryFailed",
      value: "An outbox event failed for five days and will not be tried again",
      environment: "local",
      tags: { event: "feature.created", code: "unavailable" },
    },
  ]);
});

it("keeps sending how far the outbox is behind while the drain hangs", async () => {
  const createdAt = Date.now() - DAY;
  await env.SHARD_0.prepare(
    "INSERT INTO domain_events (id, tenant_id, type, payload, created_at) VALUES (?, 'tenant', 'feature.created', '{}', ?)",
  )
    .bind(crypto.randomUUID(), createdAt)
    .run();
  const progress: number[] = [];
  const collector = createServer(async (request, response) => {
    const sent = (await text(request)).matchAll(
      /"name":"application\.outbox\.delivered_until_seconds".*?"asDouble":(\d+)/g,
    );
    progress.push(...[...sent].map((match) => Number(match[1])));
    response.end("{}");
  });
  await new Promise<void>((resolve) =>
    collector.listen(0, "127.0.0.1", resolve),
  );
  const address = collector.address();
  if (!address || typeof address === "string") throw new Error("No test port");

  let release = () => {};
  const hang = new Promise<void>((resolve) => {
    release = resolve;
  });
  let drains = 0;
  const worker = await startBackgroundWorker({
    env: {
      ...oneShard(),
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${address.port}`,
    },
    enableListen: false,
    enableTemporal: false,
    pollIntervalMs: 5,
    maintenanceIntervalMs: 20,
    drain: async () => {
      drains += 1;
      if (drains > 1) await hang;
      return { processed: 0, failed: 0 };
    },
    log: silent,
  });
  try {
    await vi.waitFor(
      async () => {
        // Sends what was recorded since the last call, so two values mean the worker kept recording.
        await closeTelemetry();
        expect(progress.length).toBeGreaterThan(1);
      },
      { timeout: 10_000 },
    );
    expect(drains).toBe(2);
    expect(new Set(progress)).toEqual(new Set([Math.floor(createdAt / 1000)]));
  } finally {
    release();
    await worker.close();
    await new Promise((resolve) => collector.close(resolve));
  }
});
