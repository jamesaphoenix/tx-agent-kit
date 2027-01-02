import { expect, it } from "vitest";
import { Effect, Schema } from "effect";
import {
  closeTelemetry,
  observe,
  run,
  type NativeMessage,
  type TraceCarrier,
} from "@tx-agent-kit/runtime";
import { Client } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { fileURLToPath } from "node:url";
import {
  linkNativeSpan,
  nativeSpan,
  nativeTelemetry,
  nativeTrace,
} from "./telemetry";

const Response = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      spans: Schema.Array(
        Schema.Struct({
          spanID: Schema.String,
          operationName: Schema.String,
          references: Schema.Array(
            Schema.Struct({
              spanID: Schema.String,
              traceID: Schema.String,
              refType: Schema.String,
            }),
          ),
        }),
      ),
    }),
  ),
});
it("joins real Temporal workflow and activity spans to Effect spans through the Collector", async () => {
  const urls = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({ collector: Schema.String, jaeger: Schema.String }),
    ),
  )(process.env.OTEL_TEST_URLS);
  const config = { OTEL_EXPORTER_OTLP_ENDPOINT: urls.collector };
  const telemetry = nativeTelemetry(config);
  const temporal = await TestWorkflowEnvironment.createLocal();
  const client = new Client({
    connection: temporal.connection,
    namespace: temporal.client.options.namespace,
    interceptors: { workflow: [telemetry.clientInterceptor] },
  });
  const traceId = crypto.randomUUID().replaceAll("-", "");
  const approvalTraceId = crypto.randomUUID().replaceAll("-", "");
  let attempts = 0;
  try {
    const worker = await Worker.create({
      connection: temporal.nativeConnection,
      namespace: client.options.namespace,
      taskQueue: "otel-native",
      plugins: telemetry.plugins,
      workflowsPath: fileURLToPath(new URL("./workflows.ts", import.meta.url)),
      activities: {
        executeNative: async (
          _message: NativeMessage,
          approvalTrace?: TraceCarrier,
        ) => {
          if (++attempts === 1) return { status: "paused" as const };
          linkNativeSpan(approvalTrace);
          const result = await run(
            observe(
              Effect.succeed({ rendered: true }),
              "native.effect",
              config,
              nativeTrace(),
            ),
          );
          return { status: "complete" as const, result };
        },
        completeNative: async () => ({ ok: true }),
      },
    });
    await worker.runUntil(async () => {
      const handle = await nativeSpan(
        "native.dispatch",
        {
          traceparent: `00-${traceId}-1234567890abcdef-01`,
          tracestate: "test=native",
        },
        () =>
          client.workflow.start("renderingWorkflow", {
            workflowId: crypto.randomUUID(),
            taskQueue: "otel-native",
            args: [
              {
                message: {
                  tenantId: "tenant",
                  eventId: "event",
                  databaseId: "shard-0",
                },
                job: { target: "rendering", deadlineAt: Date.now() + 30000 },
              },
            ],
          }),
      );
      const stopAt = Date.now() + 5000;
      const attemptCount = () => attempts;
      while (attemptCount() === 0) {
        if (Date.now() > stopAt) throw new Error("Activity did not start");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const approval = {
        traceparent: `00-${approvalTraceId}-1234567890abcdef-01`,
      };
      await nativeSpan("native.approval", approval, () =>
        handle.signal("budget-approved", "approval:0", approval),
      );
      await handle.result();
    });
  } finally {
    await temporal.teardown();
    await telemetry.shutdown();
    await closeTelemetry();
  }
  const end = Date.now() + 15000;
  for (;;) {
    try {
      const result = Schema.decodeUnknownSync(Response)(
        await (await fetch(`${urls.jaeger}/api/traces/${traceId}`)).json(),
      );
      const spans = result.data[0].spans;
      expect(
        spans.some((span) => span.operationName === "native.dispatch"),
      ).toBe(true);
      const effect = spans.find(
        (span) => span.operationName === "native.effect",
      );
      expect(effect).toBeDefined();
      const activity = spans.find(
        (span) =>
          span.operationName.includes("RunActivity") &&
          span.operationName.includes("executeNative") &&
          effect?.references.some(
            (reference) => reference.spanID === span.spanID,
          ),
      );
      expect(activity).toBeDefined();
      expect(
        activity?.references.some(
          (reference) =>
            reference.refType === "FOLLOWS_FROM" &&
            reference.traceID === approvalTraceId,
        ),
      ).toBe(true);
      expect(
        effect?.references.some(
          (reference) => reference.spanID === activity?.spanID,
        ),
      ).toBe(true);
      expect(
        spans.some(
          (span) =>
            span.operationName.includes("RunWorkflow") &&
            span.operationName.includes("renderingWorkflow"),
        ),
      ).toBe(true);
      break;
    } catch (error) {
      if (Date.now() > end) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
});
