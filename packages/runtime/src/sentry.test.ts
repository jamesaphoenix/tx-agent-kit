import { testSentry } from "@tx-agent-kit/testing";
import { DrizzleQueryError } from "drizzle-orm";
import { Effect, Logger } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fromCause } from "./errors";
import { sentryLogger, type SentryConfig } from "./sentry";

const query = 'select "id" from "session" where "token" = $1';
const outage = () =>
  fromCause(
    new DrizzleQueryError(
      query,
      ["private-token"],
      Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" }),
    ),
  );

let fetch: ReturnType<typeof mockFetch>;
const mockFetch = () =>
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response());
beforeEach(() => {
  fetch = mockFetch();
});
afterEach(() => {
  vi.useRealTimers();
});

/** Runs a program whose log goes to Sentry only. */
const log = (config: SentryConfig, program: Effect.Effect<void>) =>
  Effect.gen(function* () {
    const logger = yield* sentryLogger(config);
    yield* Effect.provideService(program, Logger.CurrentLoggers, new Set([logger]));
  }).pipe(Effect.scoped, Effect.runPromise);

it("makes an alert of an error, named after what caused it", async () => {
  const sentry = testSentry();
  await log(
    {
      SENTRY_DSN: sentry.dsn,
      ENVIRONMENT: "staging",
      RELEASE_COMMIT: "abc1234",
      OTEL_SERVICE_NAME: "api",
    },
    Effect.logError("HTTP request failed", outage()).pipe(
      Effect.annotateLogs({ "http.route": "/api/organizations", "http.response.status_code": 503 }),
      Effect.withSpan("http.request"),
    ),
  );

  expect(sentry.alerts(fetch.mock.calls)).toEqual([
    {
      title: "Error ECONNREFUSED: connect ECONNREFUSED 127.0.0.1:5432",
      message: "HTTP request failed",
      environment: "staging",
      tags: { "http.route": "/api/organizations", "http.response.status_code": "503" },
    },
  ]);
  const [[url, init]] = fetch.mock.calls;
  expect(url).toMatch(/\.sentry\.test\/api\/1\/envelope\/$/);
  expect(init?.headers).toMatchObject({
    "content-type": "application/x-sentry-envelope",
    "x-sentry-auth": expect.stringContaining("sentry_key=public"),
  });
  const lines = String(init?.body).split("\n");
  expect(lines).toHaveLength(3);
  expect(JSON.parse(lines[2])).toMatchObject({
    level: "error",
    release: "abc1234",
    server_name: "api",
    transaction: "HTTP request failed",
    fingerprint: ["{{ default }}", "HTTP request failed"],
    extra: { error: expect.stringContaining(`Failed query: ${query}`) },
    contexts: {
      trace: {
        trace_id: expect.stringMatching(/^[0-9a-f]{32}$/),
        span_id: expect.stringMatching(/^[0-9a-f]{16}$/),
      },
    },
  });
  expect(String(init?.body)).not.toContain("private-token");
});

it("names the alert of an error without a cause after its text", async () => {
  const sentry = testSentry();
  await log({ SENTRY_DSN: sentry.dsn }, Effect.logError("No worker finished a job in time"));
  expect(sentry.alerts(fetch.mock.calls)).toEqual([
    {
      title: "No worker finished a job in time",
      message: "No worker finished a job in time",
      environment: "local",
      tags: {},
    },
  ]);
});

it("makes no alert of a warning", async () => {
  const sentry = testSentry();
  await log({ SENTRY_DSN: sentry.dsn }, Effect.logWarning("A step failed", outage()));
  expect(fetch).not.toHaveBeenCalled();
});

it("sends a failure that repeats once a minute, and another one at once", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: 0 });
  const sentry = testSentry();
  const sendAll = () =>
    log(
      { SENTRY_DSN: sentry.dsn },
      Effect.all([
        Effect.logError("HTTP request failed", outage()),
        Effect.logError("HTTP request failed", outage()),
        Effect.logError("HTTP request failed", new Error("Out of memory")),
        Effect.logError("A native job failed", outage()),
      ]),
    );
  const sent = () => sentry.alerts(fetch.mock.calls).length;

  await sendAll();
  expect(sent()).toBe(3);
  vi.setSystemTime(59_000);
  await sendAll();
  expect(sent()).toBe(3);
  vi.setSystemTime(60_000);
  await sendAll();
  expect(sent()).toBe(6);
});

it("waits for the alerts that are on their way when it closes", async () => {
  let answer = () => {};
  fetch.mockImplementation(
    () =>
      new Promise((resolve) => {
        answer = () => resolve(new Response());
      }),
  );
  let closed = false;
  const done = log({ SENTRY_DSN: testSentry().dsn }, Effect.logError("Out of memory")).then(() => {
    closed = true;
  });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(closed).toBe(false);
  answer();
  await done;
});

it("shows alerts in Spotlight on a developer's machine, without a project", async () => {
  await log({ SENTRY_SPOTLIGHT: "true" }, Effect.logError("Out of memory"));
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(["http://127.0.0.1:8969/stream"]);
});

it.each([
  ["https://key@o1.ingest.de.sentry.io/450123", "https://o1.ingest.de.sentry.io/api/450123/envelope/"],
  ["https://key@sentry.example.test/errors/42", "https://sentry.example.test/errors/api/42/envelope/"],
  ["http://key@127.0.0.1:9000/42", "http://127.0.0.1:9000/api/42/envelope/"],
])("sends the alerts for %s to %s", async (dsn, url) => {
  await log({ SENTRY_DSN: dsn }, Effect.logError(crypto.randomUUID()));
  expect(fetch.mock.calls.map(([sentTo]) => sentTo)).toEqual([url]);
});

it("says so when it cannot use its setting, and sends nothing", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: 0 });
  const print = vi.spyOn(console, "warn").mockReturnValue(undefined);
  for (const [index, dsn] of [
    "https://sentry.example.test/42",
    "http://key@sentry.example.test/42",
    "https://key@sentry.example.test/project",
    "sentry",
  ].entries()) {
    vi.setSystemTime((index + 1) * 60_000);
    await log({ SENTRY_DSN: dsn }, Effect.logError("Out of memory"));
    expect(print).toHaveBeenCalledTimes(index + 1);
  }
  expect(String(print.mock.lastCall)).toContain("SENTRY_DSN");
  await log({ SENTRY_DSN: "" }, Effect.logError("Out of memory"));
  expect(print).toHaveBeenCalledTimes(4);
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  {
    hour: 1,
    answer: () => Promise.reject(new Error("connect ECONNREFUSED")),
    reason: "connect ECONNREFUSED",
  },
  { hour: 2, answer: async () => new Response(null, { status: 429 }), reason: "HTTP 429" },
])("prints $reason when Sentry does not take an alert, and goes on", async ({ hour, answer, reason }) => {
  vi.useFakeTimers({ toFake: ["Date"], now: hour * 3_600_000 });
  fetch.mockImplementation(answer);
  const print = vi.spyOn(console, "warn").mockReturnValue(undefined);
  await log({ SENTRY_DSN: testSentry().dsn }, Effect.logError("Out of memory"));
  expect(print).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(print.mock.calls[0]))).toMatchObject({
    message: "Telemetry could not be sent",
    attributes: { signal: "alerts", reason },
  });
});
