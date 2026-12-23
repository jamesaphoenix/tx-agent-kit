import { makeEdgeClient } from "@tx-agent-kit/application/api";
import { createMcpFetchHandler } from "@tx-agent-kit/mcp";
import {
  createInMemoryRateLimiter,
  createMemoryKv,
  createMemoryObjectStore,
  type AppEnv,
} from "@tx-agent-kit/runtime";
import { offlineDatabase } from "@tx-agent-kit/runtime/testing";
import { Effect } from "effect";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { inspect } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApiFetchHandler } from "./router";
import { readListenAddress } from "./server";
import { startServer } from "./testing";

const emptyQueryChain = {
  from: () => emptyQueryChain,
  where: () => emptyQueryChain,
  limit: async () => [],
};
const unusedDb = Object.assign(
  offlineDatabase(),
  {
    client: {
      select: () => emptyQueryChain,
      insert: () => ({ values: () => ({ returning: async () => [] }) }),
      update: () => ({
        set: () => ({ where: () => ({ returning: async () => [] }) }),
      }),
      delete: () => ({ where: async () => [] }),
    },
  },
);

const makeUnitEnv = (overrides?: Partial<AppEnv>): AppEnv => ({
  CONTROL_DB: unusedDb,
  SHARD_0: unusedDb,
  SHARD_1: unusedDb,
  BUCKET: createMemoryObjectStore(),
  KV: createMemoryKv(),
  APP_URL: "http://127.0.0.1:4000",
  AUTH_SECRET: "unit-test-secret-at-least-32-characters",
  DEFAULT_SHARD: "shard-0",
  ENVIRONMENT: "local",
  RELEASE_COMMIT: "abc1234",
  ...overrides,
});

describe("Node HTTP API server", () => {
  let assetsDir: string;
  let outsideSecretPath: string;
  let server: Awaited<ReturnType<typeof startServer>>;

  beforeAll(async () => {
    const parentDir = await mkdtemp(join(tmpdir(), "tx-api-static-"));
    assetsDir = join(parentDir, "dist");
    outsideSecretPath = join(parentDir, "secret.txt");
    await mkdir(join(assetsDir, "assets"), { recursive: true });
    await writeFile(outsideSecretPath, "TOP_SECRET");
    await writeFile(
      join(assetsDir, "index.html"),
      "<!doctype html><html><body>SPA SHELL</body></html>",
    );
    await writeFile(
      join(assetsDir, "sitemap.xml"),
      '<?xml version="1.0" encoding="UTF-8"?><urlset></urlset>',
    );
    await writeFile(
      join(assetsDir, "robots.txt"),
      "User-agent: *\nAllow: /\n",
    );
    await writeFile(
      join(assetsDir, "assets", "app.js"),
      'console.log("app");\n',
    );
    await writeFile(
      join(assetsDir, "assets", "app.js.map"),
      '{"version":3,"sources":["app.ts"]}\n',
    );

    server = await startServer(makeUnitEnv({ ASSETS_DIR: assetsDir }));
  });

  afterAll(async () => {
    await server?.close();
    if (assetsDir) {
      await rm(join(assetsDir, ".."), { recursive: true, force: true });
    }
  });

  it("serves GET /health before DB/auth with postgres and node runtime metadata", async () => {
    const response = await fetch(`${server.url}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "ok",
      commit: "abc1234",
      provider: "postgres",
      runtime: "node",
    });
  });

  it("serves static assets with security headers, blocks .map files, and supports HEAD", async () => {
    const js = await fetch(`${server.url}/assets/app.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toContain("application/javascript");
    expect(js.headers.get("x-content-type-options")).toBe("nosniff");
    expect(js.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(await js.text()).toContain("app");

    const headJs = await fetch(`${server.url}/assets/app.js`, {
      method: "HEAD",
    });
    expect(headJs.status).toBe(200);
    expect(headJs.headers.get("content-length")).toBe(
      String('console.log("app");\n'.length),
    );
    expect(headJs.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await headJs.text()).toBe("");

    const sourceMap = await fetch(`${server.url}/assets/app.js.map`);
    expect(sourceMap.status).toBe(404);

    const sitemap = await fetch(`${server.url}/sitemap.xml`);
    expect(sitemap.status).toBe(200);
    expect(sitemap.headers.get("content-type")).toContain("application/xml");
    expect(sitemap.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await sitemap.text()).toContain("<urlset>");

    const robots = await fetch(`${server.url}/robots.txt`);
    expect(robots.status).toBe(200);
    expect(robots.headers.get("content-type")).toContain("text/plain");
    expect(robots.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await robots.text()).toContain("User-agent");

    const missingAsset = await fetch(`${server.url}/assets/missing.js`);
    expect(missingAsset.status).toBe(404);
  });

  it("serves SPA index.html fallback with security headers, keeps /feedback and /roadmap indexable, and falls through app asset paths", async () => {
    for (const path of [
      "/dashboard",
      "/dashboard/report.json",
      "/settings/api-keys",
      "/billing",
      "/native-jobs",
      "/sign-in",
      "/feedback-admin",
    ]) {
      const response = await fetch(`${server.url}${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("referrer-policy")).toBe(
        "strict-origin-when-cross-origin",
      );
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(await response.text()).toContain("SPA SHELL");
    }

    for (const publicPath of ["/feedback", "/roadmap"]) {
      const response = await fetch(`${server.url}${publicPath}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("referrer-policy")).toBe(
        "strict-origin-when-cross-origin",
      );
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("x-robots-tag")).toBeNull();
      expect(await response.text()).toContain("SPA SHELL");
    }
  });

  it("blocks path traversal and unknown routes", async () => {
    for (const path of [
      "/assets/%2e%2e%2f%2e%2e%2fsecret.txt",
      "/dashboard/%2e%2e%2fsecret.txt",
      "/assets/..%5c..%5csecret.txt",
    ]) {
      const response = await fetch(`${server.url}${path}`);
      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain("TOP_SECRET");
    }

    const normalizedEscape = await fetch(`${server.url}/%2e%2e/secret.txt`);
    expect([403, 404]).toContain(normalizedEscape.status);
    expect(await normalizedEscape.text()).not.toContain("TOP_SECRET");

    const unknown = await fetch(`${server.url}/does-not-exist`);
    expect(unknown.status).toBe(404);
  });

  it.each(["evil.example", "evil.example/assets/app.js?", "a b", ""])(
    "takes no part of an address from the Host header %j",
    async (host) => {
      const { hostname, port } = new URL(server.url);
      const socket = createConnection({ host: hostname, port: Number(port) });
      socket.end(`GET /health HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
      expect(await text(socket)).toContain('"status":"ok"');
    },
  );

  it("enforces strict request body size caps with 413 Payload Too Large", async () => {
    const oversizedApi = await fetch(`${server.url}/api/organizations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "a".repeat(1024 * 1024 + 64),
    });
    expect(oversizedApi.status).toBe(413);
    expect(await oversizedApi.json()).toEqual({
      _tag: "ValidationError",
      code: "invalid",
      message: "This request is too large.",
    });

    const oversizedWebhook = await fetch(`${server.url}/api/billing/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "b".repeat(256 * 1024 + 64),
    });
    expect(oversizedWebhook.status).toBe(413);

    const oversizedMcp = await fetch(`${server.url}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "c".repeat(256 * 1024 + 64),
    });
    expect(oversizedMcp.status).toBe(413);
  });

  it("limits a caller by address, which the last of TRUST_PROXY proxies tells", async () => {
    const limitedAs = async (
      settings: Partial<AppEnv>,
      headers: Readonly<Record<string, string>>,
      remoteAddress: string,
    ) => {
      const seenKeys: string[] = [];
      const handler = createApiFetchHandler(
        makeUnitEnv({
          ...settings,
          RATE_LIMITER: {
            limit: async ({ key }) => {
              seenKeys.push(key);
              return { success: false };
            },
          },
        }),
      );
      await handler(
        new Request("http://127.0.0.1/api/organizations", {
          method: "POST",
          headers,
          body: "{}",
        }),
        { remoteAddress },
      );
      return seenKeys;
    };
    // The caller made up the first address. Each proxy added the one it was called from.
    const forwarded = {
      "x-forwarded-for": "198.51.100.1, 203.0.113.9,::ffff:10.0.0.7",
      "x-real-ip": "198.51.100.2",
    };
    expect(await limitedAs({}, forwarded, "::ffff:10.0.0.5")).toEqual(["10.0.0.5"]);
    expect(await limitedAs({ TRUST_PROXY: 0 }, forwarded, "10.0.0.5")).toEqual(["10.0.0.5"]);
    expect(await limitedAs({ TRUST_PROXY: 1 }, forwarded, "10.0.0.5")).toEqual(["10.0.0.7"]);
    expect(await limitedAs({ TRUST_PROXY: 2 }, forwarded, "10.0.0.5")).toEqual(["203.0.113.9"]);
    expect(await limitedAs({ TRUST_PROXY: 1 }, {}, "10.0.0.5")).toEqual(["10.0.0.5"]);
    expect(await limitedAs({}, {}, "::FFFF:10.0.0.5")).toEqual(["10.0.0.5"]);
    expect(await limitedAs({}, {}, "2001:DB8::A1")).toEqual(["2001:db8::a1"]);
  });

  it("mounts /mcp and /.well-known/oauth-protected-resource/mcp in-process on the API server", async () => {
    const metadata = await fetch(
      `${server.url}/.well-known/oauth-protected-resource/mcp`,
    );
    expect(metadata.status).toBe(200);
    expect(await metadata.json()).toMatchObject({
      resource: "http://127.0.0.1:4000/mcp",
      authorization_servers: ["http://127.0.0.1:4000/api/auth"],
    });

    const mcpResponse = await fetch(`${server.url}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcpResponse.status).not.toBe(404);
    expect(mcpResponse.status).toBe(401);
    expect(mcpResponse.headers.get("www-authenticate")).toContain(
      "/.well-known/oauth-protected-resource/mcp",
    );
  });

  it("listens where PORT and HOST say, on port 4000 of every interface by default", () => {
    expect(readListenAddress({})).toEqual({ port: 4000, host: "0.0.0.0" });
    expect(readListenAddress({ PORT: "4500", HOST: "127.0.0.1" })).toEqual({
      port: 4500,
      host: "127.0.0.1",
    });
    expect(() => readListenAddress({ PORT: "http" })).toThrow("PORT");
    expect(() => readListenAddress({ PORT: "65536" })).toThrow("PORT");
  });

  it("routes Stripe webhooks before the IP rate limiter", async () => {
    const handler = createApiFetchHandler(
      makeUnitEnv({
        RATE_LIMITER: createInMemoryRateLimiter({ limit: 0 }),
        STRIPE_SECRET_KEY: "sk_test_unused",
        STRIPE_WEBHOOK_SECRET: "whsec_unused",
      }),
    );

    const webhook = await handler(
      new Request("http://127.0.0.1/api/billing/webhook", {
        method: "POST",
        body: "{}",
      }),
    );
    // Reaches Stripe signature check (400) rather than rate limit (429).
    expect(webhook.status).toBe(400);

    const api = await Effect.runPromise(
      makeEdgeClient("http://127.0.0.1", {
        fetch: (input, init) => handler(new Request(input, init)),
      }),
    );
    const refusal = await Effect.runPromise(
      Effect.flip(
        api.organizations.createOrganization({
          payload: { name: "Acme", slug: "acme" },
        }),
      ),
    );
    expect(refusal).toMatchObject({
      _tag: "RateLimitError",
      message: "Too many requests. Wait a minute and try again.",
    });
  });

  it.each([
    ["a session", "a".repeat(32)],
    ["an API key", `org_${"a".repeat(64)}`],
    ["an OAuth token", "a.b.c"],
  ])("does not take %s for a wrong one while the database is down", async (_, token) => {
    const handler = createApiFetchHandler(makeUnitEnv({ CONTROL_DB: offlineDatabase() }));
    const response = await handler(
      new Request("http://127.0.0.1/api/organizations", {
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "unavailable" });
  });

  const signedIn = { authorization: "Bearer session-of-somebody" };
  it.each([
    [
      "/api/auth/sign-in/email",
      { email: "somebody@example.test", password: "a-strong-test-password-123" },
      {},
    ],
    ["/api/auth/get-session", undefined, signedIn],
    // The library takes these for a success, for somebody who is not signed in and for a wrong key.
    ["/api/auth/sign-out", {}, signedIn],
    ["/api/auth/list-sessions", undefined, signedIn],
    ["/api/organizations", undefined, { "x-api-key": "org_key-of-somebody" }],
  ])("answers 503 when the database fails during %s, and quotes nothing", async (path, body, headers) => {
    const report = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    const prints = (["log", "warn", "error"] as const).map((level) =>
      vi.spyOn(console, level).mockReturnValue(undefined),
    );
    const handler = createApiFetchHandler(
      makeUnitEnv({
        CONTROL_DB: offlineDatabase(),
        SENTRY_DSN: "https://public@sentry.test/1",
      }),
    );
    const response = await handler(
      new Request(`http://127.0.0.1:4000${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          ...headers,
          origin: "http://127.0.0.1:4000",
          "content-type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      _tag: "UnavailableError",
      code: "unavailable",
      message: "The service is temporarily unavailable. Please try again.",
    });
    expect(report).toHaveBeenCalledTimes(1);
    const written = inspect([report, ...prints].map((spy) => spy.mock.calls), { depth: null });
    expect(written).toContain("HTTP 503 on");
    expect(written).not.toMatch(/somebody|Failed query|Better Auth/);
  });

  it("supports HEAD /health with 200 and empty body", async () => {
    const httpHead = await fetch(`${server.url}/health`, { method: "HEAD" });
    expect(httpHead.status).toBe(200);
    expect(httpHead.headers.get("content-type")).toContain("application/json");
    expect(Number(httpHead.headers.get("content-length"))).toBeGreaterThan(0);
    expect(await httpHead.text()).toBe("");

    const handler = createApiFetchHandler(makeUnitEnv());
    const directHead = await handler(
      new Request("http://127.0.0.1/health", { method: "HEAD" }),
    );
    expect(directHead.status).toBe(200);
    expect(directHead.body).toBeNull();
  });

  it("enforces maxBodyBytesForPath (413) on direct createApiFetchHandler Web Request calls", async () => {
    const handler = createApiFetchHandler(
      makeUnitEnv({
        STRIPE_SECRET_KEY: "sk_test_unused",
        STRIPE_WEBHOOK_SECRET: "whsec_unused",
      }),
    );

    const oversizedWebhook = await handler(
      new Request("http://127.0.0.1/api/billing/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "w".repeat(256 * 1024 + 1),
      }),
    );
    expect(oversizedWebhook.status).toBe(413);

    let streamCancelled = false;
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(64 * 1024));
      },
      cancel() {
        streamCancelled = true;
      },
    });
    // Node needs duplex for a stream body; the DOM RequestInit type does not list it yet.
    const streamingInit = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: oversizedStream,
      duplex: "half",
    };
    const streamingOversizedMcp = await handler(
      new Request("http://127.0.0.1/mcp", streamingInit),
    );
    expect(streamingOversizedMcp.status).toBe(413);
    expect(streamCancelled).toBe(true);

    const oversizedApi = await handler(
      new Request("http://127.0.0.1/api/organizations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "a".repeat(1024 * 1024 + 1),
      }),
    );
    expect(oversizedApi.status).toBe(413);
  });

  it("enforces RATE_LIMITER on mounted /mcp inner mutations and rejects JSON-RPC batches", async () => {
    const seenKeys: string[] = [];
    let remaining = 1;
    const createOrgCapability = {
      id: "createOrganization",
      command: "org create",
      method: "POST",
      path: "/api/organizations",
      access: "authenticated",
      status: "allowed",
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      surfaces: ["api", "sdk", "cli", "mcp"],
    };

    const handler = createApiFetchHandler(
      makeUnitEnv({
        RATE_LIMITER: {
          limit: async ({ key }) => {
            seenKeys.push(key);
            if (remaining > 0) {
              remaining -= 1;
              return { success: true };
            }
            return { success: false };
          },
        },
      }),
      {
        createMcpHandler: (mcpEnv) =>
          createMcpFetchHandler({
            ...mcpEnv,
            fetch: (innerReq) => {
              if (new URL(innerReq.url).pathname === "/api/capabilities") {
                return Promise.resolve(Response.json([createOrgCapability]));
              }
              return mcpEnv.fetch(innerReq);
            },
          }),
      },
    );

    const response = await handler(
      new Request("http://127.0.0.1:4000/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: "Bearer test-token",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "organizations_createOrganization",
            arguments: { body: { name: "Acme", slug: "acme" } },
          },
        }),
      }),
      { remoteAddress: "::FFFF:10.0.0.9" },
    );

    // Outer POST /mcp consumed token 1 without double-charging the inner API mutation;
    // a second POST /mcp hits RATE_LIMITER with the canonical caller IP and gets 429.
    expect(response.status).toBe(200);
    expect(seenKeys).toEqual(["10.0.0.9"]);

    const secondResponse = await handler(
      new Request("http://127.0.0.1:4000/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: "Bearer test-token",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "organizations_createOrganization",
            arguments: { body: { name: "Acme", slug: "acme" } },
          },
        }),
      }),
      { remoteAddress: "::FFFF:10.0.0.9" },
    );
    expect(secondResponse.status).toBe(429);
    expect(seenKeys).toEqual(["10.0.0.9", "10.0.0.9"]);

    // JSON-RPC batch is rejected with 400 on mounted /mcp.
    remaining = 10;
    const batchRes = await handler(
      new Request("http://127.0.0.1:4000/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify([
          { jsonrpc: "2.0", id: 1, method: "tools/list" },
        ]),
      }),
      { remoteAddress: "10.0.0.9" },
    );
    expect(batchRes.status).toBe(400);
  });
});
