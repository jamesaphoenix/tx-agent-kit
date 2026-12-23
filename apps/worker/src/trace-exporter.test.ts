import { afterAll, expect, it, vi } from "vitest";
import {
  BasicTracerProvider,
  SimpleSpanProcessor,
  type ReadableSpan,
} from "@opentelemetry/sdk-trace-base";
import { nativeSpan } from "./telemetry";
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
provider.register();
afterAll(() => provider.shutdown());

it("keeps the identity of a job and its approval, but not its input", async () => {
  const secret = "private-native-telemetry-sentinel";
  const approval = { traceId: "a".repeat(32), spanId: "b".repeat(16), traceFlags: 1 };
  const span = provider
    .getTracer("test")
    .startSpan("activity", { links: [{ context: approval, attributes: { input: secret } }] });
  span.setAttributes({
    temporalWorkflowId: "workflow-1",
    "temporal.approval.trace_id": approval.traceId,
    "workflow.input": secret,
  });
  span.end();
  const [sent] = exported.splice(0);
  expect(sent.attributes).toEqual({
    temporalWorkflowId: "workflow-1",
    "temporal.approval.trace_id": approval.traceId,
  });
  expect(sent.links).toEqual([{ context: approval, attributes: {} }]);
});
it("tells why a step failed, but not whose data it was", async () => {
  const refused = new Error("connect ECONNREFUSED");
  const failed = new Error("Could not mail ada@example.test", { cause: refused });
  await expect(
    nativeSpan("native.dispatch", undefined, () => Promise.reject(failed)),
  ).rejects.toBe(failed);
  const [sent] = exported.splice(0);
  expect(sent).toMatchObject({
    status: { code: 2, message: "Could not mail [EMAIL]: connect ECONNREFUSED" },
    events: [
      {
        name: "exception",
        attributes: {
          "exception.type": "Error",
          "exception.message": "Could not mail [EMAIL]",
          "exception.stacktrace": expect.stringMatching(/^Error: Could not mail \[EMAIL\]\n +at /),
        },
      },
    ],
  });
});
