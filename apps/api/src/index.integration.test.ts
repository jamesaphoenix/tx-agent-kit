import { makeEdgeClient } from "@tx-agent-kit/application/api";
import { createInMemoryRateLimiter, run, type JsonValue } from "@tx-agent-kit/runtime";
import {
  databaseVariables,
  env,
  startProcess,
} from "@tx-agent-kit/runtime/testing";
import { Effect, Schema } from "effect";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request, type IncomingMessage } from "node:http";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, assert, beforeAll, describe, expect, it, vi } from "vitest";
import { createApiFetchHandler } from "./router";
import { signIn, startServer } from "./testing";

let server: Awaited<ReturnType<typeof startServer>>;
let assetsDir: string;

beforeAll(async () => {
  assetsDir = await mkdtemp(join(tmpdir(), "tx-api-int-assets-"));
  await mkdir(join(assetsDir, "assets"), { recursive: true });
  await writeFile(
    join(assetsDir, "index.html"),
    "<!doctype html><html><body>tx-agent-kit</body></html>",
  );
  await writeFile(
    join(assetsDir, "sitemap.xml"),
    '<?xml version="1.0" encoding="UTF-8"?><urlset></urlset>',
  );
  await writeFile(join(assetsDir, "robots.txt"), "User-agent: *\nAllow: /\n");

  server = await startServer({ ...env, ASSETS_DIR: assetsDir, TRUST_PROXY: 1 });
});

afterAll(async () => {
  await server?.close();
  if (assetsDir) {
    await rm(assetsDir, { recursive: true, force: true });
  }
});

/** The proxy in front of the API tells a new address for each call, so none meets the sign-in limit. */
const newAddress = () => {
  const id = crypto.randomUUID();
  return `2001:db8:${id.slice(0, 4)}:${id.slice(4, 8)}::1`;
};

const call = async (
  path: string,
  body?: JsonValue,
  cookie?: string,
  method = body === undefined ? "GET" : "POST",
) => {
  const init: RequestInit = {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(cookie ? { cookie } : {}),
      origin: server.url,
      "x-forwarded-for": newAddress(),
    },
  };
  if (body !== undefined) init.body = JSON.stringify(body);
  return fetch(`${server.url}${path}`, init);
};

const signup = async () => {
  const response = await call("/api/auth/sign-up/email", {
    name: "Builder",
    email: `${crypto.randomUUID()}@example.test`,
    password: "a-strong-test-password-123",
  });
  expect(response.status).toBe(200);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert(cookie, "sign-up sets a session cookie");
  return cookie;
};

it("serves GET /health, SPA fallbacks, and /sitemap.xml over real Node HTTP", async () => {
  const health = await fetch(`${server.url}/health`);
  expect(health.status).toBe(200);
  expect(await health.json()).toMatchObject({
    status: "ok",
    provider: "postgres",
    runtime: "node",
  });

  const dashboard = await fetch(`${server.url}/dashboard`);
  expect(dashboard.status).toBe(200);
  expect(dashboard.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  expect(await dashboard.text()).toContain("tx-agent-kit");

  const apiKeys = await fetch(`${server.url}/settings/api-keys`);
  expect(apiKeys.status).toBe(200);
  expect(await apiKeys.text()).toContain("tx-agent-kit");

  const sitemap = await fetch(`${server.url}/sitemap.xml`);
  expect(sitemap.status).toBe(200);
  expect(sitemap.headers.get("content-type")).toContain("application/xml");
  expect(await sitemap.text()).toContain("<urlset>");
});

it("runs signup, org creation, tenant bootstrap, feature CRUD, credits, capabilities and billing via real HTTP and makeEdgeClient", async () => {
  const cookie = await signup();
  const orgResponse = await call(
    "/api/auth/organization/create",
    { name: "Test workspace", slug: `workspace-${crypto.randomUUID()}` },
    cookie,
  );
  expect(orgResponse.status).toBe(200);
  const org: { id: string } = await orgResponse.json();
  expect(
    (await call(`/api/organizations/${org.id}/credits`, undefined, cookie))
      .status,
  ).toBe(503);
  const bootstrap = await call(
    `/api/organizations/${org.id}/bootstrap`,
    {},
    cookie,
  );
  expect(bootstrap.status).toBe(200);

  const client = await Effect.runPromise(
    makeEdgeClient(server.url, {
      headers: { cookie, origin: server.url },
    }),
  );

  const created = await Effect.runPromise(
    client.features.createFeature({
      params: { tenantId: org.id },
      payload: {
        title: "Make search better",
        description: "A global search",
      },
    }),
  );
  expect(created.title).toBe("Make search better");

  const credits = await Effect.runPromise(
    client.credits.getCreditAccount({ params: { tenantId: org.id } }),
  );
  expect(credits.tenantId).toBe(org.id);

  const capabilities = await Effect.runPromise(
    client.auth.getCapabilities({ query: { tenantId: org.id } }),
  );
  expect(capabilities.length).toBeGreaterThan(0);

  const billingCaps = await Effect.runPromise(
    client.billing.getBillingCapabilities({ params: { tenantId: org.id } }),
  );
  expect(billingCaps.checkoutAvailable).toBe(false);

  expect(
    (
      await call(
        `/api/organizations/${org.id}/features/${created.id}/vote`,
        {},
        cookie,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await call(
        `/api/organizations/${org.id}/features/${created.id}`,
        { status: "planned" },
        cookie,
        "PATCH",
      )
    ).status,
  ).toBe(200);
  const audit = await env.SHARD_0.prepare(
    "SELECT action FROM audit_log WHERE tenant_id = ?",
  )
    .bind(org.id)
    .all();
  expect(audit.results).toHaveLength(2);
  const invalid = await call(
    `/api/organizations/${org.id}/features`,
    { title: "", description: "" },
    cookie,
  );
  expect(invalid.status).toBe(400);
});

it("rejects anonymous and foreign-tenant reads and writes", async () => {
  expect((await call("/api/organizations")).status).toBe(401);
  for (const token of ["a".repeat(32), `org_${"a".repeat(64)}`, "a.b.c"]) {
    const answer = await fetch(`${server.url}/api/organizations`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(answer.status, token).toBe(401);
    expect(await answer.json()).toMatchObject({ code: "unauthorized" });
  }
  const cookie = await signup();
  expect(
    (await call("/api/organizations/foreign/features", undefined, cookie))
      .status,
  ).toBe(403);
  expect(
    (await call("/api/organizations/foreign/bootstrap", {}, cookie)).status,
  ).toBe(403);
  expect(
    (await call("/api/organizations/foreign/credits", undefined, cookie))
      .status,
  ).toBe(403);
});

it("rejects forged Stripe webhooks before any database mutation", async () => {
  const handler = createApiFetchHandler({
    ...env,
    STRIPE_SECRET_KEY: "sk_test_unused",
    STRIPE_WEBHOOK_SECRET: "whsec_unused",
  });
  const response = await handler(
    new Request(`${server.url}/api/billing/webhook`, {
      method: "POST",
      headers: { "stripe-signature": "t=123,v1=forged" },
      body: '{"id":"forged"}',
    }),
  );
  expect(response.status).toBe(400);
  expect(
    await env.CONTROL_DB.prepare(
      "SELECT id FROM billing_webhook_events WHERE id = ?",
    )
      .bind("forged")
      .first(),
  ).toBeNull();
});

it("immediately signs in a newly registered account and permits a subsequent email sign-in", async () => {
  const email = `${crypto.randomUUID()}@example.test`;
  const password = "immediate-signin-password-123";
  const registration = await call("/api/auth/sign-up/email", {
    name: "Immediate access",
    email,
    password,
  });
  expect(registration.status).toBe(200);
  const cookie = registration.headers.get("set-cookie")?.split(";")[0];
  expect(cookie).toBeTruthy();
  const session = await call("/api/auth/get-session", undefined, cookie);
  expect(session.status).toBe(200);
  expect(await session.json()).toMatchObject({ user: { email } });
  expect((await call("/api/organizations", undefined, cookie)).status).toBe(
    200,
  );
  // Only a POST signs out.
  expect((await call("/api/auth/sign-out", undefined, cookie)).status).toBe(404);
  expect((await call("/api/auth/sign-out", {}, cookie)).status).toBe(200);
  expect((await call("/api/organizations", undefined, cookie)).status).toBe(401);
  const signin = await call("/api/auth/sign-in/email", { email, password });
  expect(signin.status).toBe(200);
  expect(signin.headers.get("set-cookie")).toBeTruthy();
  const denied = await call("/api/auth/sign-in/email", {
    email,
    password: "wrong-password-123",
  });
  expect(denied.status).toBe(401);
});

it("refuses a fourth wrong password within ten seconds, whatever address the visitor makes up", async () => {
  const guess = async (visitor: string) => {
    const response = await fetch(`${server.url}/api/auth/sign-in/email`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: server.url,
        "x-forwarded-for": `${newAddress()}, ${visitor}`,
      },
      body: '{"email":"nobody@example.test","password":"wrong-password-123"}',
    });
    return response.status;
  };
  const visitor = newAddress();
  expect(await guess(visitor)).toBe(401);
  expect(await guess(visitor)).toBe(401);
  expect(await guess(visitor)).toBe(401);
  expect(await guess(visitor)).toBe(429);
  expect(await guess(newAddress())).toBe(401);
});

it("refuses an API key that has used up its requests for the minute, and no other key", async () => {
  const { callApi, client, tenantId } = await run(
    signIn({ ...env, API_KEY_RATE_LIMITER: createInMemoryRateLimiter({ limit: 2 }) }),
  );
  const createKey = Effect.map(
    client.keys.createApiKey({
      params: { tenantId },
      payload: { name: "Reports", expiresIn: 86400, operations: ["api:read"] },
    }),
    ({ key }) => key,
  );
  const [busy, quiet] = await run(Effect.all([createKey, createKey]));
  const read = (key: string) =>
    callApi(`http://localhost:3310/api/organizations/${tenantId}/workspaces`, {
      headers: { "x-api-key": key },
    });

  expect((await read(busy)).status).toBe(200);
  expect((await read(busy)).status).toBe(200);
  const refused = await read(busy);
  expect(refused.status).toBe(429);
  expect(await refused.json()).toEqual({
    _tag: "RateLimitError",
    code: "rate_limited",
    message: "This API key has made too many requests. Wait a minute and try again.",
  });
  expect((await read(quiet)).status).toBe(200);
});

it("reports billing availability instead of offering broken checkout and portal actions", async () => {
  const cookie = await signup();
  const response = await call(
    "/api/auth/organization/create",
    { name: "Billing review", slug: crypto.randomUUID() },
    cookie,
  );
  const org: { id: string } = await response.json();
  await call(`/api/organizations/${org.id}/bootstrap`, {}, cookie);
  const capabilities = await call(
    `/api/organizations/${org.id}/billing/capabilities`,
    undefined,
    cookie,
  );
  expect(capabilities.status).toBe(200);
  expect(await capabilities.json()).toMatchObject({
    checkoutAvailable: false,
    portalAvailable: false,
    message: expect.stringContaining("not configured"),
  });
  expect(
    (await call(`/api/organizations/${org.id}/billing/checkout`, {}, cookie))
      .status,
  ).toBe(503);
});

it("returns complete workspace contracts after a fresh signin and supports explicit organization updates", async () => {
  const cookie = await signup();
  const response = await call(
    "/api/organizations",
    { name: "Teams", slug: crypto.randomUUID() },
    cookie,
  );
  expect(response.status).toBe(200);
  const org = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String }))(
    await response.json(),
  );
  const created = await call(
    `/api/organizations/${org.id}/workspaces`,
    { name: "Prototype" },
    cookie,
  );
  expect(created.status).toBe(200);
  const workspace = Schema.decodeUnknownSync(
    Schema.Struct({ id: Schema.String, memberCount: Schema.Number }),
  )(await created.json());
  expect(workspace.memberCount).toBe(0);
  const delivery = await call(
    `/api/organizations/${org.id}/email/delivery`,
    undefined,
    cookie,
  );
  expect(delivery.status).toBe(200);
  expect(await delivery.json()).toMatchObject({
    mode: "preview",
    message: expect.stringContaining("no email is sent"),
  });
  const changed = await call(
    `/api/organizations/${org.id}/workspaces/${workspace.id}`,
    { name: "Renamed" },
    cookie,
    "PATCH",
  );
  expect(changed.status).toBe(200);
  expect(await changed.json()).toMatchObject({ name: "Renamed" });
});

it("accepts a mail client's one-click unsubscribe POST without a session", async () => {
  const cookie = await signup();
  const created = await call(
    "/api/organizations",
    { name: "One click", slug: `one-click-${crypto.randomUUID()}` },
    cookie,
  );
  expect(created.status).toBe(200);
  const org: { id: string } = await created.json();
  const token = crypto.randomUUID();
  await env.SHARD_0.prepare(
    "INSERT INTO email_preferences (id, tenant_id, recipient, token) VALUES (?, ?, ?, ?)",
  )
    .bind(crypto.randomUUID(), org.id, "one-click@example.test", token)
    .run();

  const path = `/api/unsubscribe/${org.id}/${token}`;
  const init = {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "List-Unsubscribe=One-Click",
  };
  const response = await fetch(`${server.url}${path}`, init);
  expect(response.status).toBe(200);
  const preference = await env.SHARD_0.prepare(
    "SELECT unsubscribed_at FROM email_preferences WHERE token = ?",
  )
    .bind(token)
    .first<{ unsubscribed_at: number | null }>();
  expect(preference?.unsubscribed_at).not.toBeNull();
});

describe("the process", () => {
  const startApi = (port: string) =>
    startProcess(new URL("./index.ts", import.meta.url), {
      ...databaseVariables,
      HOST: "127.0.0.1",
      PORT: port,
    });

  it("answers the open requests before it stops, which is not an error", async () => {
    const api = startApi("0");
    const address = await vi.waitFor(
      () => {
        const [url] = /http:\/\/127\.0\.0\.1:\d+/.exec(api.output()) ?? [];
        assert(url, api.output());
        return url;
      },
      { timeout: 60_000 },
    );
    const signIn = request(`${address}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", expect: "100-continue" },
    });
    signIn.flushHeaders();
    // The API reads this request, and waits for the rest of it.
    await once(signIn, "continue");
    // Nothing ever comes over this connection.
    const silent = createConnection(Number(new URL(address).port), "127.0.0.1");
    await once(silent, "connect");

    const exitCode = api.stop();
    await vi.waitFor(() =>
      expect(fetch(`${address}/health`)).rejects.toThrow(),
    );
    const response = new Promise<IncomingMessage>((resolve, reject) => {
      signIn.once("response", resolve).once("error", reject);
    });
    signIn.end('{"email":"nobody@example.test","password":"wrong-password"}');
    expect((await response).statusCode).toBe(401);
    const answered = performance.now();
    expect(await exitCode).toBe(0);
    // Neither the silent connection nor the one that could bring another request holds up the stop.
    expect(performance.now() - answered).toBeLessThan(5_000);
  }, 120_000);

  it("ends with an error when its port is taken", async () => {
    const api = startApi(new URL(server.url).port);
    expect(await api.exitCode).toBe(1);
    expect(api.output()).toContain("EADDRINUSE");
  });
});
