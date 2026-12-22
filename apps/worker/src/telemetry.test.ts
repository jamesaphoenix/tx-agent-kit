import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createdExporters: Array<{
  readonly url?: string;
  readonly headers?: Record<string, string>;
}> = [];

vi.mock("@opentelemetry/exporter-trace-otlp-http", () => ({
  OTLPTraceExporter: class FakeOtlpTraceExporter {
    constructor(config?: {
      readonly url?: string;
      readonly headers?: Record<string, string>;
    }) {
      createdExporters.push({
        ...(config?.url !== undefined ? { url: config.url } : {}),
        ...(config?.headers !== undefined ? { headers: config.headers } : {}),
      });
    }
    export(
      _spans: readonly object[],
      resultCallback: (result: { readonly code: number }) => void,
    ) {
      resultCallback({ code: 0 });
    }
    async shutdown() {}
    async forceFlush() {}
  },
}));

import { nativeTelemetry, observeNative } from "./telemetry";

const ENV_KEYS = [
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_ACCESS_CLIENT_ID",
  "OTEL_ACCESS_CLIENT_SECRET",
  "OTEL_ALLOW_INSECURE_INTERNAL",
  "OTEL_SERVICE_NAME",
  "OTEL_SERVICE_VERSION",
  "ENVIRONMENT",
] as const;

describe("nativeTelemetry OTLP hardening", () => {
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> =
    {};

  beforeEach(() => {
    createdExporters.length = 0;
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = savedEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("rejects arbitrary plaintext external HTTP endpoints like http://evil.example:4318", async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://evil.example:4318";
    process.env.OTEL_ACCESS_CLIENT_ID = "cf-id";
    process.env.OTEL_ACCESS_CLIENT_SECRET = "cf-secret";

    const telemetry = await nativeTelemetry("prod", "worker");
    try {
      expect(telemetry.plugins).toHaveLength(0);
      expect(createdExporters).toHaveLength(0);
    } finally {
      await telemetry.shutdown();
    }
  });

  it("never transmits CF-Access-Client-Secret over plaintext http://otel-collector:4318", async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://otel-collector:4318";
    process.env.OTEL_ACCESS_CLIENT_ID = "cf-id";
    process.env.OTEL_ACCESS_CLIENT_SECRET = "cf-secret";

    const telemetry = await nativeTelemetry("local", "worker");
    try {
      expect(telemetry.plugins).toHaveLength(1);
      expect(createdExporters).toHaveLength(1);
      expect(createdExporters[0]?.url).toBe(
        "http://otel-collector:4318/v1/traces",
      );
      expect(createdExporters[0]?.headers).toEqual({});
      expect(
        JSON.stringify(createdExporters[0]?.headers ?? {}),
      ).not.toContain("cf-secret");
      expect(
        JSON.stringify(createdExporters[0]?.headers ?? {}),
      ).not.toContain("CF-Access-Client-Secret");
    } finally {
      await telemetry.shutdown();
    }
  });

  it("forwards OTEL_ALLOW_INSECURE_INTERNAL for private hosts without leaking Access headers", async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://10.0.0.15:4318";
    process.env.OTEL_ACCESS_CLIENT_ID = "cf-id";
    process.env.OTEL_ACCESS_CLIENT_SECRET = "cf-secret";

    const blocked = await nativeTelemetry("staging", "worker");
    await blocked.shutdown();
    expect(blocked.plugins).toHaveLength(0);
    expect(blocked.runtimeOptions).toEqual({});
    expect(createdExporters).toHaveLength(0);

    process.env.OTEL_ALLOW_INSECURE_INTERNAL = "true";
    const allowed = await nativeTelemetry("staging", "worker");
    try {
      expect(allowed.plugins).toHaveLength(1);
      expect(createdExporters).toHaveLength(1);
      expect(createdExporters[0]?.url).toBe("http://10.0.0.15:4318/v1/traces");
      expect(createdExporters[0]?.headers).toEqual({});
    } finally {
      await allowed.shutdown();
    }
  });

  it("attaches Cloudflare Access headers only when exporting over HTTPS", async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "https://otel.example.com:4318/";
    process.env.OTEL_ACCESS_CLIENT_ID = "cf-id";
    process.env.OTEL_ACCESS_CLIENT_SECRET = "cf-secret";

    const telemetry = await nativeTelemetry("prod", "worker");
    try {
      expect(telemetry.plugins).toHaveLength(1);
      expect(createdExporters).toHaveLength(1);
      expect(createdExporters[0]?.url).toBe(
        "https://otel.example.com:4318/v1/traces",
      );
      expect(createdExporters[0]?.headers).toEqual({
        "CF-Access-Client-Id": "cf-id",
        "CF-Access-Client-Secret": "cf-secret",
      });
      expect(telemetry.runtimeOptions).toMatchObject({
        telemetryOptions: {
          metrics: {
            otel: {
              url: "https://otel.example.com:4318/v1/metrics",
              http: true,
              headers: {
                "CF-Access-Client-Id": "cf-id",
                "CF-Access-Client-Secret": "cf-secret",
              },
            },
            globalTags: { "service.name": "tx-agent-kit-prod-worker" },
          },
        },
      });
    } finally {
      await telemetry.shutdown();
    }
  });

  it("sends the logs and metrics of finished work before the process ends", async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://otel-collector:4318";
    const sent = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => Response.json({}));
    try {
      const telemetry = await nativeTelemetry("local", "worker");
      await observeNative("native.activity", async () => "done");
      expect(sent).not.toHaveBeenCalled();
      await telemetry.shutdown();
      expect(sent.mock.calls.map(([url]) => String(url)).sort()).toEqual([
        "http://otel-collector:4318/v1/logs",
        "http://otel-collector:4318/v1/metrics",
        "http://otel-collector:4318/v1/traces",
      ]);
    } finally {
      sent.mockRestore();
    }
  });
});
