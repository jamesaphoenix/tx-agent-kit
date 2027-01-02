import { emailSendsFactory } from "@domains/email/testing";
import { domainEventsFactory } from "@domains/outbox/testing";
import { expect, it } from "@effect/vitest";
import { createTenantScenario } from "@tx-agent-kit/application/testing";
import { closeTelemetry, connect, logging, type AppEnv } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { testSentry, workerContext } from "@tx-agent-kit/testing";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, vi } from "vitest";
import { runBackground } from "./background";

const DAY = 24 * 60 * 60 * 1000;
const db = connect(env.SHARD_0);

const settings = {
  ENVIRONMENT: "staging",
  RESEND_API_KEY: "test-resend-key",
  EMAIL_FROM: "sender@example.test",
} as const;

/** Runs it on one database during the test. The clock stands still, so no interval ever passes by itself. */
const startBackground = (overrides: Partial<AppEnv> = {}) => {
  const running = { ...env, SHARD_1: env.SHARD_0, ...settings, ...overrides };
  return runBackground(running).pipe(logging(running), Effect.forkScoped);
};

const query = <A>(action: () => PromiseLike<A>) => Effect.promise(action);
const eventually = (check: () => void | Promise<void>) =>
  query(() => vi.waitFor(check, { timeout: 10_000, interval: 20 }));

/** Lets one minute after the other pass, until `check` holds. */
const minutesLater = (check: () => boolean) =>
  TestClock.adjust("1 minute").pipe(
    Effect.andThen(TestClock.withLive(Effect.sleep("20 millis"))),
    Effect.repeat({ until: check }),
  );

/** Answers every request to another service. */
const answerFetch = (
  answer: (url: string) => Response | Promise<Response>,
) => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url) => answer(String(url)));
  return {
    requests: fetch.mock.calls,
    recipients: () =>
      fetch.mock.calls
        .filter(([url]) => String(url).startsWith("https://api.resend.com/"))
        .map(([, init]) => JSON.parse(String(init?.body)).to),
  };
};
const accept = () => Response.json({ id: "accepted" });

const statuses = async (table: "event_deliveries" | "email_sends") => {
  const { results } = await env.SHARD_0.prepare(
    `SELECT status FROM ${table}`,
  ).all<{ status: string }>();
  return results.map(({ status }) => status);
};

/** Test files share one database and run one after another. */
const removeWork = async () => {
  for (const table of ["event_deliveries", "domain_events", "email_sends"])
    await env.SHARD_0.prepare(`DELETE FROM ${table}`).run();
};
beforeEach(removeWork);
afterEach(removeWork);

it.effect("sends the email about a new event as soon as it is committed", () =>
  Effect.gen(function* () {
    const { recipients } = answerFetch(accept);
    const email = `${crypto.randomUUID()}@example.test`;
    const { organization } = yield* createTenantScenario(env, { email });
    yield* startBackground();
    // The event about the new organization has been handled, so now everything waits.
    yield* eventually(async () => {
      expect(await statuses("event_deliveries")).toEqual(["accepted"]);
    });
    const before = recipients().length;

    yield* query(() =>
      domainEventsFactory.insert(workerContext, db, {
        tenantId: organization.id,
        type: "feature.created",
      }),
    );
    yield* eventually(() => {
      expect(recipients().slice(before)).toContain(email);
    });
  }),
);

it.effect("sends waiting emails although another step fails, and tells Sentry when that one goes on failing", () =>
  Effect.gen(function* () {
    const sentry = testSentry();
    const { recipients, requests } = answerFetch((url) =>
      url.startsWith("https://api.stripe.com/")
        ? Response.json(
            { error: { type: "invalid_request_error", message: "Refused" } },
            { status: 401 },
          )
        : accept(),
    );
    yield* query(() =>
      emailSendsFactory.insert(workerContext, db, {
        tenantId: "tenant",
        recipient: "person@example.test",
        createdAt: Date.now(),
      }),
    );
    yield* startBackground({
      STRIPE_SECRET_KEY: "test-stripe-key",
      STRIPE_TOPUP_PRICE_ID: "price_test",
      STRIPE_TOPUP_CREDITS: "100",
      SENTRY_DSN: sentry.dsn,
    });
    yield* eventually(() => {
      expect(recipients()).toContain("person@example.test");
    });
    expect(sentry.alerts(requests)).toEqual([]);

    yield* minutesLater(() => sentry.alerts(requests).length > 0);
    expect(sentry.alerts(requests)).toMatchObject([
      {
        title: "Error: Refused",
        message: "A background step failed five times in a row",
        environment: "staging",
        tags: { step: "sweepRecharge" },
      },
    ]);
  }),
);

it.effect("finishes the email it is sending before it stops", () =>
  Effect.gen(function* () {
    let answer = (_response: Response) => {};
    const answered = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const { recipients } = answerFetch(() => answered);
    yield* query(() =>
      emailSendsFactory.insert(workerContext, db, {
        tenantId: "tenant",
        createdAt: Date.now(),
      }),
    );
    const background = yield* startBackground();
    yield* eventually(() => {
      expect(recipients()).toHaveLength(1);
    });

    const stopping = yield* Effect.forkScoped(Fiber.interrupt(background));
    yield* TestClock.withLive(Effect.sleep("200 millis"));
    expect(stopping.pollUnsafe()).toBeUndefined();
    answer(accept());
    yield* Fiber.join(stopping);
    expect(yield* query(() => statuses("email_sends"))).toContain("sent");
  }),
);

it.effect("keeps telling how far the outbox is behind while the delivery hangs", () =>
  Effect.gen(function* () {
    const createdAt = Date.now() - DAY;
    yield* query(() =>
      domainEventsFactory.insert(workerContext, db, {
        tenantId: "tenant",
        type: "feature.created",
        createdAt,
      }),
    );
    const progress: number[] = [];
    const collector = createServer((request, response) => {
      void text(request).then((body) => {
        const sent = body.matchAll(
          /"name":"application\.outbox\.delivered_until_seconds".*?"asDouble":(\d+)/g,
        );
        progress.push(...[...sent].map((match) => Number(match[1])));
        response.end("{}");
      });
    });
    yield* Effect.acquireRelease(
      Effect.callback<void>((resume) => {
        collector.listen(0, "127.0.0.1", () => resume(Effect.void));
      }),
      () =>
        Effect.callback<void>((resume) => {
          collector.close(() => resume(Effect.void));
        }),
    );
    const address = collector.address();
    if (!address || typeof address === "string") throw new Error("No test port");

    // Whoever holds this lock can still read the table, and nobody else can write to it.
    const blocker = yield* query(() => env.SHARD_0.pool.connect());
    yield* query(() => blocker.query("BEGIN"));
    yield* query(() =>
      blocker.query("LOCK TABLE event_deliveries IN EXCLUSIVE MODE"),
    );
    yield* startBackground({
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${address.port}`,
    });
    yield* Effect.addFinalizer(() =>
      query(async () => {
        await blocker.query("ROLLBACK");
        blocker.release();
      }),
    );

    // Every flush sends what was recorded since the last one, so two values mean it goes on.
    while (progress.length < 2) {
      yield* TestClock.adjust("1 minute");
      yield* TestClock.withLive(Effect.sleep("20 millis"));
      yield* query(closeTelemetry);
    }
    expect(new Set(progress)).toEqual(new Set([Math.floor(createdAt / 1000)]));
  }),
);
