import { failure } from "@tx-agent-kit/runtime";
import { testSentry } from "@tx-agent-kit/testing";
import { DrizzleQueryError } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { httpRoute, observeHttp } from "./telemetry";
const traceId = "1234567890abcdef1234567890abcdef";
it("correlates early client errors and forwards the HTTP span as the application parent", async () => {
  let forwarded = "";
  const response = await observeHttp(
    new Request("https://test/api/modules", {
      headers: { traceparent: `00-${traceId}-1234567890abcdef-01` },
    }),
    {},
    async (request) => {
      forwarded = request.headers.get("traceparent") ?? "";
      return Response.json({ error: "Invalid input" }, { status: 400 });
    },
  );
  expect(response.status).toBe(400);
  expect(response.headers.get("x-request-id")).toBe(traceId);
  expect(response.headers.get("traceparent")).toBe(forwarded);
  expect(forwarded).not.toBe(`00-${traceId}-1234567890abcdef-01`);
});
it("creates safe context for malformed parents and keeps raw IDs out of route labels", async () => {
  expect(
    httpRoute(
      new Request("https://test/api/organizations/private-tenant/workspaces"),
    ),
  ).toBe("/api/organizations/:tenantId/workspaces");
  for (const [path, route] of [
    ["/api/private-input-sentinel?token=secret", "unmatched"],
    ["/api/auth/callback/google?code=secret", "/api/auth/*"],
    ["/api/billing/webhook", "/api/billing/webhook"],
    ["/v1/private/feedback/items/rating/secret", "/v1/private/feedback/*"],
  ])
    expect(httpRoute(new Request(`https://test${path}`))).toBe(route);
  const response = await observeHttp(
    new Request("https://test/api/modules", {
      headers: { traceparent: "malformed" },
    }),
    {},
    async () => new Response("OK"),
  );
  expect(response.headers.get("traceparent")).toMatch(
    /^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/,
  );
});
it("tells Sentry why a request failed, and answers without waiting for it", async () => {
  const sentry = testSentry();
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(() => new Promise<Response>(() => {}));
  const response = await observeHttp(
    new Request("https://test/api/modules"),
    { SENTRY_DSN: sentry.dsn },
    async () => {
      throw new Error("Stripe has no such price");
    },
  );
  expect(response.status).toBe(503);
  expect(sentry.alerts(fetch.mock.calls)).toMatchObject([
    {
      title: "Error: Stripe has no such price",
      message: "HTTP request failed",
      tags: { "http.route": "/api/modules", "http.response.status_code": "503" },
    },
  ]);
}, 1_000);
it.each(["/v1/email/feedback", "/.well-known/openid-configuration", "/mcp"])(
  "keeps the details of a failure of %s to itself",
  async (path) => {
    const response = await observeHttp(
      new Request(`https://test${path}`),
      {},
      async () => Response.json({ message: "secret" }, { status: 503 }),
    );
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("secret");
  },
);
it.each([
  { path: "/api/organizations", route: "/api/organizations", why: "a request" },
  { path: "/api/health", route: "/api/health", why: "a health probe" },
  { path: "/pricing", route: "unmatched", why: "a page" },
])("logs once why $why failed, and tells the caller only that it did", async ({ path, route }) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const response = await observeHttp(new Request(`https://test${path}`), {}, async () => {
    throw new DrizzleQueryError(
      'select "id" from "session" where "token" = $1',
      ["private-token"],
      new Error("connect ECONNREFUSED 127.0.0.1:5432"),
    );
  });
  const lines = log.mock.calls.map(([line]) => String(line));
  log.mockRestore();

  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    _tag: "UnavailableError",
    code: "unavailable",
    message: "The service is temporarily unavailable. Please try again.",
  });
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0])).toMatchObject({
    message: "HTTP request failed",
    trace_id: response.headers.get("x-request-id"),
    attributes: { "http.route": route, "http.response.status_code": 503 },
    error: expect.stringMatching(/Failed query: select.*connect ECONNREFUSED/s),
  });
  expect(lines[0]).not.toContain("private-token");
});
it("says so when it cannot close the answer that it replaces", async () => {
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const body = new ReadableStream({
    cancel: () => Promise.reject(new Error("The upstream connection broke")),
  });
  const response = await observeHttp(
    new Request("https://test/api/modules"),
    {},
    async () => new Response(body, { status: 503 }),
  );
  expect(response.status).toBe(503);
  expect(log.mock.calls).toEqual([
    [expect.stringMatching(/An answer could not be closed.*The upstream connection broke/)],
  ]);
});
it("tells the caller about a mistake of their own that a handler throws, and the log why", async () => {
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  const response = await observeHttp(
    new Request("https://test/api/organizations"),
    {},
    async () => {
      throw failure("conflict", "This name is taken.", new Error("duplicate key"));
    },
  );
  const lines = log.mock.calls.map(([line]) => String(line));
  log.mockRestore();
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0])).toMatchObject({
    message: "HTTP request rejected",
    error: expect.stringMatching(/This name is taken\..*duplicate key/s),
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({
    _tag: "ConflictError",
    code: "conflict",
    message: "This name is taken.",
  });
});

it("cancels replaced 5xx response bodies and strips stale headers like content-encoding and set-cookie", async () => {
  let cancelled = false;
  const response = await observeHttp(
    new Request("https://test/api/modules"),
    {},
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          cancel() {
            cancelled = true;
          },
          start(controller) {
            controller.enqueue(new TextEncoder().encode("secret-stack-trace"));
          },
        }),
        {
          status: 502,
          headers: {
            "content-encoding": "gzip",
            "transfer-encoding": "chunked",
            "set-cookie": "session=leaked",
            "x-custom": "drop-me",
          },
        },
      ),
  );
  expect(response.status).toBe(502);
  expect(cancelled).toBe(true);
  expect(response.headers.get("content-type")).toBe("application/json");
  expect(response.headers.get("content-encoding")).toBeNull();
  expect(response.headers.get("transfer-encoding")).toBeNull();
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(response.headers.get("x-custom")).toBeNull();
  expect(response.headers.get("traceparent")).toMatch(
    /^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/,
  );
  expect(response.headers.get("x-request-id")).toMatch(/^[a-f0-9]{32}$/);
  expect(await response.json()).toEqual({
    _tag: "UnavailableError",
    code: "unavailable",
    message: "The service is temporarily unavailable. Please try again.",
  });
});
it("sends health probes straight to the handler without trace context or span headers", async () => {
  const incoming = `00-${traceId}-1234567890abcdef-01`;
  for (const [method, path] of [
    ["GET", "/api/health"],
    ["GET", "/api/health/"],
    ["HEAD", "/api/health"],
  ]) {
    let seen: Request | undefined;
    const request = new Request(`https://test${path}`, {
      method,
      headers: { traceparent: incoming, tracestate: "vendor=kept" },
    });
    const response = await observeHttp(request, {}, async (forwarded) => {
      seen = forwarded;
      return new Response("OK");
    });
    expect(seen).toBe(request);
    expect(response.headers.get("traceparent")).toBeNull();
    expect(response.headers.get("x-request-id")).toBeNull();
  }
});
it("keeps tracing near-miss health paths and other methods", async () => {
  for (const [method, path] of [
    ["POST", "/api/health"],
    ["GET", "/api/health/extra"],
    ["GET", "/api/healthz"],
    ["GET", "/api/auth/health"],
  ]) {
    const response = await observeHttp(
      new Request(`https://test${path}`, { method }),
      {},
      async () => new Response("OK"),
    );
    expect(response.headers.get("x-request-id")).toMatch(/^[a-f0-9]{32}$/);
  }
});
