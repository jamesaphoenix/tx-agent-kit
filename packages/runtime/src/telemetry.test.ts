import { assert, describe, it, expect } from "vitest";
import { Effect } from "effect";
import { createServer } from "node:http";
import { failure } from "./index";
import {
  clearTelemetryCache,
  traceCarrier,
  continueTrace,
  currentTrace,
  redactTelemetry,
  resolveAllowedOtlpUrl,
  resolveOtlpHeaders,
  resolveTelemetry,
  observe,
} from "./telemetry";
const carrier = {
  traceparent: "00-1234567890abcdef1234567890abcdef-1234567890abcdef-01",
  tracestate: "vendor=123",
};
describe("distributed context", () => {
  it("validates remote input and preserves tracestate", () => {
    expect(traceCarrier(new Headers(carrier))).toEqual(carrier);
    expect(
      traceCarrier(
        new Headers({
          traceparent: carrier.traceparent.replace(
            "1234567890abcdef1234567890abcdef",
            "0".repeat(32),
          ),
        }),
      ),
    ).toBeUndefined();
    expect(
      traceCarrier(new Headers({ traceparent: "invalid" })),
    ).toBeUndefined();
  });
  it("isolates concurrent invocations", async () => {
    const other = {
      ...carrier,
      traceparent: carrier.traceparent.replace(
        "1234567890abcdef1234567890abcdef",
        "a".repeat(32),
      ),
    };
    const results = await Promise.all(
      [carrier, other].map((parent) =>
        Effect.runPromise(
          continueTrace(currentTrace.pipe(Effect.withSpan("test")), parent),
        ),
      ),
    );
    expect(results[0]?.traceparent.split("-")[1]).toBe(
      carrier.traceparent.split("-")[1],
    );
    expect(results[1]?.traceparent.split("-")[1]).toBe("a".repeat(32));
    expect(results[0]?.tracestate).toBe("vendor=123");
  });
  it("bounds and redacts diagnostic strings", () => {
    expect(redactTelemetry("Bearer abc token=xyz password=secret")).toBe(
      "Bearer [REDACTED] token=[REDACTED] password=[REDACTED]",
    );
    expect(redactTelemetry("x".repeat(9000))).toHaveLength(4096);
  });
});
async function captureSignals(run: (endpoint: string) => Promise<void>) {
  const signals: Record<string, string[]> = {};
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    (signals[request.url ?? ""] ??= []).push(Buffer.concat(chunks).toString());
    response.writeHead(200, { "content-type": "application/json" });
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("No test port");
    await run(`http://127.0.0.1:${address.port}`);
    return Object.fromEntries(
      Object.entries(signals).map(([path, bodies]) => [
        path,
        bodies.join("\n"),
      ]),
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
it("exports safe classified warning logs for expected domain failures", async () => {
  const signals = await captureSignals(async (endpoint) => {
    await Effect.runPromiseExit(
      observe(
        Effect.fail(failure("invalid", "private-input-sentinel")),
        "test.domain-failure",
        { OTEL_EXPORTER_OTLP_ENDPOINT: endpoint },
      ),
    );
  });
  expect(signals["/v1/logs"]).toContain('"severityText":"Warn"');
  expect(signals["/v1/logs"]).toContain('"key":"error.code"');
  expect(signals["/v1/logs"]).toContain('"stringValue":"invalid"');
  expect(JSON.stringify(signals)).not.toContain("private-input-sentinel");
});
it("counts defects as failures and emits safe error logs", async () => {
  const signals = await captureSignals(async (endpoint) => {
    await Effect.runPromiseExit(
      observe(Effect.die("private-defect-sentinel"), "test.defect", {
        OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
      }),
    );
  });
  expect(signals["/v1/metrics"]).toContain('"name":"application.failures"');
  expect(signals["/v1/logs"]).toContain('"severityText":"Error"');
  expect(signals["/v1/logs"]).toContain('"stringValue":"defect"');
  expect(JSON.stringify(signals)).not.toContain("private-defect-sentinel");
});
it("keeps a successful product operation successful when the collector is unavailable", async () => {
  const { observe } = await import("./telemetry");
  const started = Date.now();
  expect(
    await Effect.runPromise(
      observe(Effect.succeed(42), "test.outage", {
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:1",
      }),
    ),
  ).toBe(42);
  expect(Date.now() - started).toBeLessThan(2500);
  expect(
    await Effect.runPromise(
      observe(Effect.succeed(43), "test.invalid-config", {
        OTEL_EXPORTER_OTLP_ENDPOINT: "invalid",
      }),
    ),
  ).toBe(43);
});
it("memoizes OTLP exporter layers and metric registries per config signature", () => {
  clearTelemetryCache();
  const configA = {
    OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
    OTEL_SERVICE_NAME: "edge-api",
    ENVIRONMENT: "local",
  };
  const first = resolveTelemetry(configA);
  const second = resolveTelemetry({ ...configA });
  const distinct = resolveTelemetry({
    ...configA,
    OTEL_SERVICE_NAME: "edge-worker",
  });
  expect(first).toBeDefined();
  expect(second).toBe(first);
  expect(second?.layer).toBe(first?.layer);
  expect(second?.registry).toBe(first?.registry);
  expect(distinct).toBeDefined();
  expect(distinct).not.toBe(first);
  expect(distinct?.registry).not.toBe(first?.registry);

  const secretValue = "super-secret-otel-access-token";
  const httpsConfig = {
    OTEL_EXPORTER_OTLP_ENDPOINT: "https://otel.example.com",
    OTEL_SERVICE_NAME: "edge-api",
    ENVIRONMENT: "prod",
  };
  const authed = resolveTelemetry({
    ...httpsConfig,
    OTEL_ACCESS_CLIENT_ID: "client-id-1",
    OTEL_ACCESS_CLIENT_SECRET: secretValue,
  });
  const rotated = resolveTelemetry({
    ...httpsConfig,
    OTEL_ACCESS_CLIENT_ID: "client-id-1",
    OTEL_ACCESS_CLIENT_SECRET: "rotated-secret-value",
  });
  expect(authed).toBeDefined();
  expect(authed?.signature).not.toContain(secretValue);
  expect(authed?.signature).toMatch(/^[0-9a-f]{16}$/);
  expect(rotated?.signature).not.toBe(authed?.signature);
});
it("validates OTLP endpoints and restricts CF-Access credentials to HTTPS", async () => {
  clearTelemetryCache();

  // Localhost and compose otel-collector HTTP are allowed without opt-in.
  expect(
    resolveAllowedOtlpUrl({
      OTEL_EXPORTER_OTLP_ENDPOINT: "  http://127.0.0.1:4318  ",
    })?.href,
  ).toBe("http://127.0.0.1:4318/");
  expect(
    resolveAllowedOtlpUrl({
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318",
    })?.hostname,
  ).toBe("localhost");
  expect(
    resolveAllowedOtlpUrl({
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://[::1]:4318",
    })?.hostname,
  ).toBe("[::1]");
  expect(
    resolveAllowedOtlpUrl({
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://otel-collector:4318",
      ENVIRONMENT: "prod",
    })?.hostname,
  ).toBe("otel-collector");

  // External plaintext HTTP is always rejected, even with allowInsecureInternal enabled.
  expect(
    resolveAllowedOtlpUrl({
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://evil.example:4318",
      ENVIRONMENT: "prod",
    }),
  ).toBeUndefined();
  expect(
    resolveAllowedOtlpUrl({
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://evil.example:4318",
      allowInsecureInternal: true,
    }),
  ).toBeUndefined();
  expect(
    resolveAllowedOtlpUrl({
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://evil.example:4318",
      OTEL_ALLOW_INSECURE_INTERNAL: "true",
    }),
  ).toBeUndefined();
  expect(
    resolveTelemetry({
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://evil.example:4318",
      allowInsecureInternal: true,
    }),
  ).toBeUndefined();
  // Public IPv4 and IPv6 addresses are rejected even with allowInsecureInternal.
  for (const publicEndpoint of [
    "http://172.15.0.1:4318",
    "http://172.32.0.1:4318",
    "http://192.169.1.1:4318",
    "http://8.8.8.8:4318",
    "http://[2001:db8::1]:4318",
  ]) {
    expect(
      resolveAllowedOtlpUrl({
        OTEL_EXPORTER_OTLP_ENDPOINT: publicEndpoint,
        allowInsecureInternal: true,
      }),
    ).toBeUndefined();
  }

  // Internal/private HTTP hosts require allowInsecureInternal opt-in.
  for (const internalEndpoint of [
    "http://collector:4318",
    "http://collector.internal:4318",
    "http://collector.local:4318",
    "http://collector.otel.svc:4318",
    "http://collector.otel.svc.cluster.local:4318",
    "http://10.0.0.5:4318",
    "http://172.16.0.5:4318",
    "http://172.31.255.1:4318",
    "http://192.168.1.5:4318",
    "http://127.0.0.2:4318",
  ]) {
    expect(
      resolveAllowedOtlpUrl({
        OTEL_EXPORTER_OTLP_ENDPOINT: internalEndpoint,
      }),
    ).toBeUndefined();
    expect(
      resolveAllowedOtlpUrl({
        OTEL_EXPORTER_OTLP_ENDPOINT: internalEndpoint,
        allowInsecureInternal: true,
      }),
    ).toBeDefined();
  }
  expect(
    resolveTelemetry({
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.internal:4318",
      OTEL_ALLOW_INSECURE_INTERNAL: "true",
    }),
  ).toBeDefined();

  // process.env.OTEL_ALLOW_INSECURE_INTERNAL also opts in internal hosts only, never public hosts.
  const previousEnv = process.env.OTEL_ALLOW_INSECURE_INTERNAL;
  process.env.OTEL_ALLOW_INSECURE_INTERNAL = "true";
  try {
    expect(
      resolveAllowedOtlpUrl({
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.internal:4318",
      }),
    ).toBeDefined();
    expect(
      resolveAllowedOtlpUrl({
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://evil.example:4318",
      }),
    ).toBeUndefined();
  } finally {
    if (previousEnv === undefined) {
      delete process.env.OTEL_ALLOW_INSECURE_INTERNAL;
    } else {
      process.env.OTEL_ALLOW_INSECURE_INTERNAL = previousEnv;
    }
  }

  // Non-HTTP(S) schemes and invalid/empty URLs are always rejected.
  for (const badEndpoint of [
    "",
    "   ",
    "not-a-url",
    "ftp://otel-collector:4318",
    "file:///tmp/otlp",
  ]) {
    expect(
      resolveAllowedOtlpUrl({
        OTEL_EXPORTER_OTLP_ENDPOINT: badEndpoint,
        allowInsecureInternal: true,
      }),
    ).toBeUndefined();
  }

  // HTTPS is allowed for any valid host and attaches CF-Access credentials when both are non-empty.
  const httpsUrl = resolveAllowedOtlpUrl({
    OTEL_EXPORTER_OTLP_ENDPOINT: "https://otel.example.com",
  });
  assert(httpsUrl);
  expect(httpsUrl.href).toBe("https://otel.example.com/");
  expect(
    resolveOtlpHeaders(httpsUrl, {
      OTEL_ACCESS_CLIENT_ID: "cf-id",
      OTEL_ACCESS_CLIENT_SECRET: "cf-secret",
    }),
  ).toEqual({
    "CF-Access-Client-Id": "cf-id",
    "CF-Access-Client-Secret": "cf-secret",
  });
  expect(
    resolveOtlpHeaders(httpsUrl, {
      OTEL_ACCESS_CLIENT_ID: "cf-id",
      OTEL_ACCESS_CLIENT_SECRET: "   ",
    }),
  ).toBeUndefined();

  // Plaintext HTTP NEVER receives CF-Access-Client-* credentials.
  const internalUrl = resolveAllowedOtlpUrl({
    OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.internal:4318",
    allowInsecureInternal: true,
  });
  assert(internalUrl);
  expect(
    resolveOtlpHeaders(internalUrl, {
      OTEL_ACCESS_CLIENT_ID: "cf-id",
      OTEL_ACCESS_CLIENT_SECRET: "cf-secret",
    }),
  ).toBeUndefined();

  // Verify on the wire that plaintext HTTP export omits CF-Access headers even if configured.
  const seenHeaders: Record<string, string | string[] | undefined>[] = [];
  const server = createServer((request, response) => {
    seenHeaders.push(request.headers);
    request.resume();
    response.writeHead(200, { "content-type": "application/json" });
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test port");
    await Effect.runPromise(
      observe(Effect.succeed("ok"), "test.http-no-cf-headers", {
        OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${address.port}`,
        OTEL_ACCESS_CLIENT_ID: "should-not-leak-id",
        OTEL_ACCESS_CLIENT_SECRET: "should-not-leak-secret",
      }),
    );
    expect(seenHeaders.length).toBeGreaterThan(0);
    for (const headers of seenHeaders) {
      expect(headers["cf-access-client-id"]).toBeUndefined();
      expect(headers["cf-access-client-secret"]).toBeUndefined();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
