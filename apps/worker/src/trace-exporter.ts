import type { SpanExporter, ReadableSpan } from "@opentelemetry/sdk-trace-base";
import { errorText, redactTelemetry, reportTelemetryExport } from "@tx-agent-kit/runtime";
const allowed = new Set([
  "temporal.activity.outcome",
  "temporalWorkflowId",
  "temporalActivityId",
  "temporalUpdateId",
  "run_id",
  "code.function",
  "code.namespace",
  "temporal.approval.trace_id",
  "temporal.approval.span_id",
]);
/** The Temporal SDK owns the tracing contract; only bounded, reviewed attributes leave this process. */
export function safeTraceExporter(delegate: SpanExporter): SpanExporter {
  return {
    export(spans, result) {
      const safe = spans.map((span): ReadableSpan => ({
        ...span,
        spanContext: () => span.spanContext(),
        resource: span.resource,
        instrumentationLibrary: span.instrumentationLibrary,
        status: {
          ...span.status,
          ...(span.status.message ? { message: "Operation failed" } : {}),
        },
        attributes: Object.fromEntries(
          Object.entries(span.attributes)
            .filter(([key, value]) => allowed.has(key) && !Array.isArray(value))
            .slice(0, 24)
            .map(([key, value]) => [
              key,
              typeof value === "string" ? redactTelemetry(value) : value,
            ]),
        ),
        events: span.events.slice(0, 16).map((event) => ({
          ...event,
          attributes: Object.fromEntries(
            Object.entries(event.attributes ?? {})
              .filter(([key]) => key === "exception.type")
              .map(([key, value]) => [
                key,
                typeof value === "string" ? redactTelemetry(value) : value,
              ]),
          ),
        })),
        links: span.links
          .slice(0, 16)
          .map((link) => ({ ...link, attributes: {} })),
      }));
      delegate.export(safe, (outcome) => {
        if (outcome.code !== 0) reportTelemetryExport("traces", errorText(outcome.error));
        result(outcome);
      });
    },
    shutdown: () => delegate.shutdown(),
    forceFlush: () => delegate.forceFlush?.() ?? Promise.resolve(),
  };
}
