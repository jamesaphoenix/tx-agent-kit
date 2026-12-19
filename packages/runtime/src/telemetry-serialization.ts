import { Layer } from "effect";
import { HttpBody } from "effect/http";
import { OtlpSerialization, type OtlpResource } from "effect/observability";
import { redactTelemetry } from "./telemetry";
const allowed = new Set([
  "operation",
  "operation.outcome",
  "error.code",
  "error.type",
  "fiberId",
  "code.function",
  "code.namespace",
  "http.request.method",
  "http.response.status_code",
  "http.route",
  "status.interrupted",
  "span.label",
  "exception.type",
]);
const attributes = (values: readonly OtlpResource.KeyValue[]) =>
  values
    .filter(
      (value) =>
        allowed.has(value.key) &&
        !value.value.arrayValue &&
        !value.value.kvlistValue &&
        !value.value.bytesValue,
    )
    .slice(0, 24)
    .map((value) => ({
      ...value,
      value:
        typeof value.value.stringValue === "string"
          ? { stringValue: redactTelemetry(value.value.stringValue) }
          : value.value,
    }));
/** Keep raw error stacks, headers and arbitrary payload annotations out of OTLP. */
export const safeOtlpSerialization = Layer.succeed(
  OtlpSerialization.OtlpSerialization,
  {
    traces: (data) =>
      HttpBody.jsonUnsafe({
        resourceSpans: data.resourceSpans.map((resource) => ({
          ...resource,
          scopeSpans: resource.scopeSpans.map((scope) => ({
            ...scope,
            spans: scope.spans.map((span) => ({
              ...span,
              attributes: attributes(span.attributes),
              status: {
                ...span.status,
                ...(span.status.message ? { message: "Operation failed" } : {}),
              },
              events: span.events.slice(0, 16).map((event) => ({
                ...event,
                attributes: attributes(event.attributes),
              })),
              links: span.links.slice(0, 16).map((link) => ({
                ...link,
                attributes: attributes(link.attributes ?? []),
              })),
            })),
          })),
        })),
      }),
    metrics: (data) => HttpBody.jsonUnsafe(data),
    logs: (data) =>
      HttpBody.jsonUnsafe({
        resourceLogs: data.resourceLogs.map((resource) => ({
          ...resource,
          scopeLogs: resource.scopeLogs?.map((scope) => ({
            ...scope,
            logRecords: scope.logRecords?.map((record) => ({
              ...record,
              attributes: attributes(record.attributes ?? []),
            })),
          })),
        })),
      }),
  },
);
