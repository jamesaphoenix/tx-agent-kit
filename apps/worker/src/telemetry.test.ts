import { afterEach, expect, it, vi } from "vitest";
import { nativeTelemetry } from "./telemetry";

const createdExporters: Array<{
  readonly url?: string;
  readonly headers?: Record<string, string>;
}> = [];

vi.mock("@opentelemetry/exporter-trace-otlp-http", () => ({
  OTLPTraceExporter: class {
    constructor(config: (typeof createdExporters)[number]) {
      createdExporters.push(config);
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

const credentials = {
  OTEL_ACCESS_CLIENT_ID: "cf-id",
  OTEL_ACCESS_CLIENT_SECRET: "cf-secret",
};
const accessHeaders = {
  "CF-Access-Client-Id": "cf-id",
  "CF-Access-Client-Secret": "cf-secret",
};

/** What the SDK is told to do with these settings, and the trace exporters it made. */
const configured = async (settings: Parameters<typeof nativeTelemetry>[0]) => {
  const telemetry = nativeTelemetry({ ...credentials, ...settings });
  await telemetry.shutdown();
  return telemetry;
};

afterEach(() => {
  createdExporters.length = 0;
});

it("sends nothing without encryption to a host outside this machine or network", async () => {
  for (const settings of [
    {
      ENVIRONMENT: "prod",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://evil.example:4318",
    },
    {
      ENVIRONMENT: "staging",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://10.0.0.15:4318",
    },
  ]) {
    const telemetry = await configured(settings);
    expect(telemetry.plugins).toEqual([]);
    expect(telemetry.runtimeOptions).toEqual({});
  }
  expect(createdExporters).toEqual([]);
});

it("keeps the Cloudflare Access secret to itself when it sends without encryption", async () => {
  await configured({
    ENVIRONMENT: "local",
    OTEL_EXPORTER_OTLP_ENDPOINT: "http://otel-collector:4318",
  });
  await configured({
    ENVIRONMENT: "staging",
    OTEL_ALLOW_INSECURE_INTERNAL: "true",
    OTEL_EXPORTER_OTLP_ENDPOINT: "http://10.0.0.15:4318",
  });
  expect(createdExporters).toMatchObject([
    { url: "http://otel-collector:4318/v1/traces", headers: {} },
    { url: "http://10.0.0.15:4318/v1/traces", headers: {} },
  ]);
  expect(JSON.stringify(createdExporters)).not.toContain("cf-secret");
});

it("sends traces and Temporal's own metrics to the collector, with its credentials", async () => {
  const telemetry = await configured({
    ENVIRONMENT: "prod",
    OTEL_SERVICE_NAME: "kit-prod-worker",
    OTEL_EXPORTER_OTLP_ENDPOINT: "https://otel.example.com:4318/",
  });
  expect(telemetry.plugins).toHaveLength(1);
  expect(createdExporters).toMatchObject([
    {
      url: "https://otel.example.com:4318/v1/traces",
      headers: accessHeaders,
    },
  ]);
  expect(telemetry.runtimeOptions).toMatchObject({
    telemetryOptions: {
      metrics: {
        otel: {
          url: "https://otel.example.com:4318/v1/metrics",
          http: true,
          headers: accessHeaders,
        },
        globalTags: { "service.name": "kit-prod-worker" },
      },
    },
  });
});
