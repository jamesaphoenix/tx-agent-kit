import { Schema } from "effect";
export const TraceDocument = Schema.Struct({
  spans: Schema.optional(
    Schema.Array(
      Schema.Struct({
        spanId: Schema.String,
        name: Schema.String,
        labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      }),
    ),
  ),
});
export const LogDocument = Schema.Struct({
  entries: Schema.optional(
    Schema.Array(
      Schema.Struct({
        trace: Schema.optional(Schema.String),
        spanId: Schema.optional(Schema.String),
      }),
    ),
  ),
});
export const MetricDocument = Schema.Struct({
  data: Schema.optional(
    Schema.Struct({
      result: Schema.Array(
        Schema.Struct({
          value: Schema.Tuple([Schema.Number, Schema.String]),
        }),
      ),
    }),
  ),
});
/** Health probes are deliberately untraced, so the canary exercises a cheap public read operation instead. */
export const canaryRoute = "/api/modules";
export const canaryOperation = "application.getModules";
export function canaryTrace(trace: typeof TraceDocument.Type) {
  const spans = trace.spans ?? [];
  return (
    spans.some((span) => span.name === "http.request") &&
    spans.some((span) => span.name === canaryOperation)
  );
}
export function correlatedLogs(
  logs: typeof LogDocument.Type,
  trace: typeof TraceDocument.Type,
  tracePath: string,
) {
  const spanIds = new Set(
    (trace.spans ?? [])
      .filter((span) => /^\d{1,20}$/.test(span.spanId))
      .map((span) => BigInt(span.spanId).toString(16).padStart(16, "0")),
  );
  return (logs.entries ?? []).some(
    (entry) =>
      entry.trace === tracePath &&
      entry.spanId !== undefined &&
      spanIds.has(entry.spanId),
  );
}
/** Query timestamp(counter > 0), not the existence of a potentially stale series. */
export function freshMetrics(
  metrics: typeof MetricDocument.Type,
  startedSeconds: number,
) {
  return (metrics.data?.result ?? []).some((sample) => {
    const timestamp = Number(sample.value[1]);
    return Number.isFinite(timestamp) && timestamp >= startedSeconds - 1;
  });
}
