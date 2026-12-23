import { expect, it, vi } from "vitest";
import {
  BasicTracerProvider,
  SimpleSpanProcessor,
  type ReadableSpan,
} from "@opentelemetry/sdk-trace-base";
import { safeTraceExporter } from "./trace-exporter";
it("prints why the collector did not take the traces", () => {
  const print = vi.spyOn(console, "warn").mockReturnValue(undefined);
  const exporter = safeTraceExporter({
    export: (_spans, result) => result({ code: 1, error: new Error("connect ECONNREFUSED") }),
    shutdown: async () => {},
  });
  exporter.export([], () => {});
  expect(JSON.parse(String(print.mock.calls[0]))).toMatchObject({
    message: "Telemetry could not be sent",
    attributes: { signal: "traces", reason: "connect ECONNREFUSED" },
  });
});
it("retains Temporal identity and approval references while dropping input, exception text and link attributes", async () => {
  const exported: ReadableSpan[] = [];
  const provider = new BasicTracerProvider();
  provider.addSpanProcessor(
    new SimpleSpanProcessor(
      safeTraceExporter({
        export: (spans, result) => {
          exported.push(...spans);
          result({ code: 0 });
        },
        shutdown: async () => {},
      }),
    ),
  );
  const secret = "private-native-telemetry-sentinel";
  const span = provider.getTracer("test").startSpan("activity", {
    links: [
      {
        context: {
          traceId: "a".repeat(32),
          spanId: "b".repeat(16),
          traceFlags: 1,
        },
        attributes: { input: secret },
      },
    ],
  });
  span.setAttributes({
    temporalWorkflowId: "workflow-1",
    "temporal.approval.trace_id": "a".repeat(32),
    "workflow.input": secret,
  });
  span.recordException(new Error(secret));
  span.setStatus({ code: 2, message: secret });
  span.end();
  await provider.forceFlush();
  expect(exported).toHaveLength(1);
  expect(exported[0].attributes.temporalWorkflowId).toBe("workflow-1");
  expect(exported[0].attributes["temporal.approval.trace_id"]).toBe(
    "a".repeat(32),
  );
  expect(exported[0].links[0].context.traceId).toBe("a".repeat(32));
  const signals = {
    attributes: exported[0].attributes,
    events: exported[0].events,
    links: exported[0].links,
    status: exported[0].status,
  };
  expect(JSON.stringify(signals)).not.toContain(secret);
  await provider.shutdown();
});
