import { Layer } from "effect";
import { HttpBody } from "effect/http";
import { OtlpSerialization, type OtlpResource } from "effect/observability";
import { redactTelemetry } from "./safe-errors";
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
/** Keeps raw errors, headers and payloads out of the traces. The log is safe already (logger.ts). */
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
    logs: (data) => HttpBody.jsonUnsafe(data),
  },
);
