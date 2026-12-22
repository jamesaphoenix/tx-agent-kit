import { createMcpFetchHandler } from "@tx-agent-kit/mcp";
import {
  createInMemoryRateLimiter,
  createMemoryKv,
  createMemoryObjectStore,
  createNoopQueue,
  createNoopWorkflow,
  type AppEnv,
} from "@tx-agent-kit/runtime";
import { offlineDatabase } from "@tx-agent-kit/runtime/testing";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readProcessDatabaseUrls, readProcessOverrides, resolveApiListenConfig } from "./configuration";
import { normalizeIp } from "./middleware/client-ip";
import { resolveRequestProtocol, writeWebResponseToNode, type NodeWritableResponse } from "./node-http";
import { createApiFetchHandler } from "./router";
import { startApiServer, type ApiServerHandle } from "./server";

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
  JOBS: createNoopQueue(),
  EVENTS: createNoopWorkflow(),
  MAINTENANCE: createNoopWorkflow(),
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
  let server: ApiServerHandle;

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

    server = await startApiServer(
      makeUnitEnv({
        ASSETS_DIR: assetsDir,
      }),
      { port: 0, host: "127.0.0.1" },
    );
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

  it("redirects /journal to /blog with a relative 308 Location and rejects //evil.com/journal and malformed Host with 400", async () => {
    const response = await fetch(`${server.url}/journal/hello?ref=1`, {
      redirect: "manual",
    });
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("/blog/hello?ref=1");

    const rawHttpRequest = (raw: string): Promise<string> =>
      new Promise((resolveRaw, rejectRaw) => {
        const socket = createConnection(
          { host: "127.0.0.1", port: server.port },
          () => {
            socket.write(raw);
          },
        );
        let output = "";
        socket.on("data", (chunk) => {
          output += chunk.toString("utf8");
        });
        socket.on("end", () => resolveRaw(output));
        socket.on("error", rejectRaw);
      });

    const spoofedHostRedirect = await rawHttpRequest(
      "GET /journal/post?x=1 HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n",
    );
    expect(spoofedHostRedirect).toContain("HTTP/1.1 308");
    expect(spoofedHostRedirect.toLowerCase()).toContain(
      "\r\nlocation: /blog/post?x=1\r\n",
    );

    const protocolRelative = await rawHttpRequest(
      "GET //evil.com/journal HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n",
    );
    expect(protocolRelative).toContain("HTTP/1.1 400");

    const malformedHost = await rawHttpRequest(
      "GET /health HTTP/1.1\r\nHost: evil.example/path\r\nConnection: close\r\n\r\n",
    );
    expect(malformedHost).toContain("HTTP/1.1 400");
  });

  it("enforces strict request body size caps with 413 Payload Too Large and bounded server timeouts", async () => {
    expect(server.server.headersTimeout).toBe(15_000);
    expect(server.server.requestTimeout).toBe(60_000);
    expect(server.server.keepAliveTimeout).toBe(65_000);

    const oversizedApi = await fetch(`${server.url}/api/organizations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "a".repeat(1024 * 1024 + 64),
    });
    expect(oversizedApi.status).toBe(413);

    const oversizedWebhook = await fetch(`${server.url}/api/billing/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "b".repeat(256 * 1024 + 64),
    });
    expect(oversizedWebhook.status).toBe(413);

    const oversizedNative = await fetch(
      `${server.url}/api/internal/native/load`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "c".repeat(256 * 1024 + 64),
      },
    );
    expect(oversizedNative.status).toBe(413);
  });

  it("does not hang when client disconnects during backpressure and cancels unread streams", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(64));
      },
      cancel() {
        cancelled = true;
      },
    });
    let fakeDestroyed = false;
    let fakeEnded = false;
    const fakeEmitter = new EventEmitter();
    const fakeRes: NodeWritableResponse = {
      statusCode: 200,
      statusMessage: "",
      get destroyed() {
        return fakeDestroyed;
      },
      get writableEnded() {
        return fakeEnded;
      },
      setHeader() {},
      write() {
        // Trigger backpressure and immediately simulate peer disconnect on next tick.
        queueMicrotask(() => {
          fakeDestroyed = true;
          fakeEmitter.emit("close");
        });
        return false;
      },
      end() {
        fakeEnded = true;
      },
      once(event, listener) {
        fakeEmitter.once(event, listener);
      },
      off(event, listener) {
        fakeEmitter.off(event, listener);
      },
    };

    await writeWebResponseToNode(
      new Response(stream, { status: 200 }),
      fakeRes,
      "GET",
    );
    expect(cancelled).toBe(true);
    expect(fakeEmitter.listenerCount("drain")).toBe(0);
    expect(fakeEmitter.listenerCount("close")).toBe(0);
    expect(fakeEmitter.listenerCount("error")).toBe(0);

    let headCancelled = false;
    const headStream = new ReadableStream<Uint8Array>({
      cancel() {
        headCancelled = true;
      },
    });
    let headEnded = false;
    const headEmitter = new EventEmitter();
    const headRes: NodeWritableResponse = {
      statusCode: 200,
      statusMessage: "",
      destroyed: false,
      get writableEnded() {
        return headEnded;
      },
      setHeader() {},
      write() {
        return true;
      },
      end() {
        headEnded = true;
      },
      once(event, listener) {
        headEmitter.once(event, listener);
      },
      off(event, listener) {
        headEmitter.off(event, listener);
      },
    };
    await writeWebResponseToNode(
      new Response(headStream, { status: 200 }),
      headRes,
      "HEAD",
    );
    expect(headCancelled).toBe(true);
    expect(headRes.writableEnded).toBe(true);
  });

  it("keys rate limiter by remoteAddress and only trusts rightmost x-forwarded-for when TRUST_PROXY=true", async () => {
    const seenKeys: string[] = [];
    const handler = createApiFetchHandler(
      makeUnitEnv({
        RATE_LIMITER: {
          limit: async ({ key }) => {
            seenKeys.push(key);
            return { success: false };
          },
        },
      }),
    );

    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      delete process.env.TRUST_PROXY;
      await handler(
        new Request("http://127.0.0.1/api/organizations", {
          method: "POST",
          headers: {
            "x-forwarded-for": "198.51.100.1, 203.0.113.9",
            "x-real-ip": "198.51.100.2",
          },
          body: "{}",
        }),
        { remoteAddress: "::ffff:10.0.0.5" },
      );
      expect(seenKeys.at(-1)).toBe("10.0.0.5");

      process.env.TRUST_PROXY = "true";
      await handler(
        new Request("http://127.0.0.1/api/organizations", {
          method: "POST",
          headers: {
            "x-forwarded-for": "198.51.100.1, 203.0.113.9",
          },
          body: "{}",
        }),
        { remoteAddress: "10.0.0.5" },
      );
      expect(seenKeys.at(-1)).toBe("203.0.113.9");
    } finally {
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
    }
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

  it("fails closed on invalid ENVIRONMENT or production AUTH_SECRET and forwards OTLP + API_PORT/API_HOST overrides", () => {
    expect(resolveApiListenConfig({ API_PORT: "4123", API_HOST: "127.0.0.1" })).toEqual({
      port: 4123,
      host: "127.0.0.1",
    });
    expect(
      resolveApiListenConfig({
        PORT: "4500",
        API_PORT: "4123",
        HOST: "0.0.0.0",
        API_HOST: "127.0.0.1",
      }),
    ).toEqual({ port: 4500, host: "0.0.0.0" });

    expect(() =>
      readProcessOverrides(4000, "0.0.0.0", { ENVIRONMENT: "development" }),
    ).toThrow(/Unrecognized ENVIRONMENT/);

    expect(() =>
      readProcessOverrides(4000, "0.0.0.0", { NODE_ENV: "production" }),
    ).toThrow(/NODE_ENV=production/);

    expect(() =>
      readProcessOverrides(4000, "0.0.0.0", {
        NODE_ENV: "production",
        ENVIRONMENT: "local",
      }),
    ).toThrow(/NODE_ENV=production/);

    expect(() =>
      readProcessOverrides(4000, "0.0.0.0", {
        NODE_ENV: "production",
        ENVIRONMENT: "prod",
        AUTH_SECRET: "too-short",
      }),
    ).toThrow(/AUTH_SECRET/);

    const prodOverrides = readProcessOverrides(4000, "0.0.0.0", {
      NODE_ENV: "production",
      ENVIRONMENT: "prod",
      AUTH_SECRET: "a-very-strong-production-secret-over-32-chars",
      OTEL_ACCESS_CLIENT_ID: "cf-id",
      OTEL_ACCESS_CLIENT_SECRET: "cf-secret",
      OTEL_ALLOW_INSECURE_INTERNAL: "true",
    });
    expect(prodOverrides.ENVIRONMENT).toBe("prod");
    expect(prodOverrides.OTEL_ACCESS_CLIENT_ID).toBe("cf-id");
    expect(prodOverrides.OTEL_ACCESS_CLIENT_SECRET).toBe("cf-secret");
    expect(prodOverrides.OTEL_ALLOW_INSECURE_INTERNAL).toBe("true");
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

    const rateLimited = await handler(
      new Request("http://127.0.0.1/api/organizations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(rateLimited.status).toBe(429);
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

  it("canonicalizes uppercase ::FFFF: and IPv6 addresses in normalizeIp and rate limiting", async () => {
    expect(normalizeIp("::FFFF:10.0.0.5")).toBe("10.0.0.5");
    expect(normalizeIp("  ::ffff:10.0.0.5  ")).toBe("10.0.0.5");
    expect(normalizeIp("2001:DB8::A1")).toBe("2001:db8::a1");

    const seenKeys: string[] = [];
    const handler = createApiFetchHandler(
      makeUnitEnv({
        RATE_LIMITER: {
          limit: async ({ key }) => {
            seenKeys.push(key);
            return { success: false };
          },
        },
      }),
    );

    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      delete process.env.TRUST_PROXY;
      await handler(
        new Request("http://127.0.0.1/api/organizations", {
          method: "POST",
          body: "{}",
        }),
        { remoteAddress: "::FFFF:10.0.0.5" },
      );
      await handler(
        new Request("http://127.0.0.1/api/organizations", {
          method: "POST",
          body: "{}",
        }),
        { remoteAddress: "2001:DB8::A1" },
      );
      expect(seenKeys).toEqual(["10.0.0.5", "2001:db8::a1"]);
    } finally {
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
    }
  });

  it("uses rightmost non-empty x-forwarded-proto only when TRUST_PROXY=true", () => {
    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      delete process.env.TRUST_PROXY;
      expect(
        resolveRequestProtocol(
          { headers: { "x-forwarded-proto": "https, http" } },
          "http://127.0.0.1:4000",
        ),
      ).toBe("http:");

      process.env.TRUST_PROXY = "true";
      expect(
        resolveRequestProtocol(
          { headers: { "x-forwarded-proto": "http, https" } },
          "http://127.0.0.1:4000",
        ),
      ).toBe("https:");
      expect(
        resolveRequestProtocol(
          { headers: { "x-forwarded-proto": "https, http, " } },
          "https://app.example.test",
        ),
      ).toBe("http:");
      expect(
        resolveRequestProtocol(
          { headers: { "x-forwarded-proto": ["http", "https"] } },
          "http://127.0.0.1:4000",
        ),
      ).toBe("https:");
    } finally {
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
    }
  });

  it("enforces maxBodyBytesForPath (413) on direct createApiFetchHandler Web Request calls", async () => {
    const handler = createApiFetchHandler(
      makeUnitEnv({
        STRIPE_SECRET_KEY: "sk_test_unused",
        STRIPE_WEBHOOK_SECRET: "whsec_unused",
        TEMPORAL_ENABLED: "true",
        NATIVE_BRIDGE_SECRET: "a-very-strong-bridge-secret-over-32-chars",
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
    const streamingOversizedNative = await handler(
      new Request("http://127.0.0.1/api/internal/native/load", streamingInit),
    );
    expect(streamingOversizedNative.status).toBe(413);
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

  it("cancels response body and does not touch headers when writeWebResponseToNode receives headersSent=true", async () => {
    let bodyCancelled = false;
    let setHeaderCalls = 0;
    let writeCalls = 0;
    let endCalls = 0;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
      },
      cancel() {
        bodyCancelled = true;
      },
    });
    const res: NodeWritableResponse = {
      statusCode: 500,
      statusMessage: "",
      headersSent: true,
      destroyed: false,
      writableEnded: false,
      setHeader() {
        setHeaderCalls += 1;
      },
      write() {
        writeCalls += 1;
        return true;
      },
      end() {
        endCalls += 1;
      },
      once() {},
      off() {},
    };

    await writeWebResponseToNode(
      new Response(stream, {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
      res,
      "GET",
    );
    expect(bodyCancelled).toBe(true);
    expect(setHeaderCalls).toBe(0);
    expect(writeCalls).toBe(0);
    expect(endCalls).toBe(0);
    expect(res.statusCode).toBe(500);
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
              return mcpEnv.fetch ? mcpEnv.fetch(innerReq) : fetch(innerReq);
            },
          }),
      },
    );

    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      delete process.env.TRUST_PROXY;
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
    } finally {
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
    }
  });

  it("prefers POSTGRES_*_URL over *_DATABASE_URL and rejects single DATABASE_URL plane collapse", () => {
    expect(
      readProcessDatabaseUrls({
        POSTGRES_CONTROL_DB_URL: "postgres://localhost/control_new",
        CONTROL_DATABASE_URL: "postgres://localhost/control_old",
        POSTGRES_SHARD_0_URL: "postgres://localhost/shard0_new",
        SHARD_0_DATABASE_URL: "postgres://localhost/shard0_old",
        POSTGRES_SHARD_1_URL: "postgres://localhost/shard1_new",
        SHARD_1_DATABASE_URL: "postgres://localhost/shard1_old",
      }),
    ).toEqual({
      CONTROL_DB: "postgres://localhost/control_new",
      SHARD_0: "postgres://localhost/shard0_new",
      SHARD_1: "postgres://localhost/shard1_new",
    });

    expect(
      readProcessDatabaseUrls({
        CONTROL_DATABASE_URL: "postgres://localhost/control_legacy",
        SHARD_0_DATABASE_URL: "postgres://localhost/shard0_legacy",
        SHARD_1_DATABASE_URL: "postgres://localhost/shard1_legacy",
      }),
    ).toEqual({
      CONTROL_DB: "postgres://localhost/control_legacy",
      SHARD_0: "postgres://localhost/shard0_legacy",
      SHARD_1: "postgres://localhost/shard1_legacy",
    });

    expect(() =>
      readProcessDatabaseUrls({
        DATABASE_URL: "postgres://localhost/single_collapsed_db",
      }),
    ).toThrow(
      /POSTGRES_CONTROL_DB_URL.*POSTGRES_SHARD_0_URL.*POSTGRES_SHARD_1_URL/,
    );
  });
});
