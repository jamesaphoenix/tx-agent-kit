import type { Attributes } from "@opentelemetry/api";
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
  "exception.type",
  "exception.message",
  "exception.stacktrace",
]);
const reviewed = (attributes: Attributes = {}): Attributes =>
  Object.fromEntries(
    Object.entries(attributes)
      .filter(([key, value]) => allowed.has(key) && !Array.isArray(value))
      .map(([key, value]) => [key, typeof value === "string" ? redactTelemetry(value) : value]),
  );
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
          ...(span.status.message ? { message: redactTelemetry(span.status.message) } : {}),
        },
        attributes: reviewed(span.attributes),
        events: span.events.map((event) => ({ ...event, attributes: reviewed(event.attributes) })),
        links: span.links.map((link) => ({ ...link, attributes: reviewed(link.attributes) })),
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
