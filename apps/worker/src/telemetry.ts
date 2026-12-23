import { context, propagation, trace } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { Resource } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { OpenTelemetryPlugin } from "@temporalio/interceptors-opentelemetry";
import { OpenTelemetryWorkflowClientInterceptor } from "@temporalio/interceptors-opentelemetry/lib/client";
import {
  errorText,
  resolveAllowedOtlpUrl,
  resolveOtlpHeaders,
  safeError,
  traceCarrier,
  type TelemetryConfig,
  type TraceCarrier,
} from "@tx-agent-kit/runtime";
import type { RuntimeOptions } from "@temporalio/worker";
import { safeTraceExporter } from "./trace-exporter";

/** Traces and metrics of the Temporal SDK. Node's context manager keeps activities that run at once apart. */
export function nativeTelemetry(config: TelemetryConfig) {
  const allowedEndpoint = resolveAllowedOtlpUrl(config);
  const instanceId = crypto.randomUUID();
  const serviceName = config.OTEL_SERVICE_NAME ?? "tx-agent-kit";
  const resource = new Resource({
    "service.name": serviceName,
    "service.version": config.RELEASE_COMMIT ?? "development",
    "service.instance.id": instanceId,
    "deployment.environment.name": config.ENVIRONMENT ?? "local",
  });
  const headers = allowedEndpoint
    ? resolveOtlpHeaders(allowedEndpoint, config)
    : undefined;
  const processor = allowedEndpoint
    ? new BatchSpanProcessor(
        safeTraceExporter(
          new OTLPTraceExporter({
            url: `${allowedEndpoint.toString().replace(/\/$/, "")}/v1/traces`,
            headers: headers ?? {},
            timeoutMillis: 1000,
          }),
        ),
        {
          maxQueueSize: 1024,
          maxExportBatchSize: 128,
          scheduledDelayMillis: 1000,
          exportTimeoutMillis: 1000,
        },
      )
    : undefined;
  const sdk = processor
    ? new NodeSDK({ resource, spanProcessors: [processor] })
    : undefined;
  sdk?.start();
  // Temporal's Rust core records worker, poller and workflow metrics itself and exports them only
  // when `Runtime.install` is told where. The alerts in monitoring/production/gcp read these series.
  const runtimeOptions = (
    allowedEndpoint
      ? {
          telemetryOptions: {
            metrics: {
              otel: {
                url: `${allowedEndpoint.toString().replace(/\/$/, "")}/v1/metrics`,
                http: true,
                headers: headers ?? {},
                metricsExportInterval: "15s",
              },
              // Core's resource has no instance id, so two workers would write the same series.
              globalTags: {
                "service.name": serviceName,
                "service.instance.id": instanceId,
              },
            },
          },
        }
      : {}
  ) satisfies RuntimeOptions;
  return {
    runtimeOptions,
    plugins: processor
      ? [new OpenTelemetryPlugin({ resource, spanProcessor: processor })]
      : [],
    clientInterceptor: new OpenTelemetryWorkflowClientInterceptor(),
    shutdown: async () => {
      await sdk?.shutdown();
    },
  };
}

export function nativeSpan<A>(
  name: string,
  carrier: TraceCarrier | null | undefined,
  action: () => Promise<A>,
): Promise<A> {
  const parent = carrier
    ? propagation.extract(context.active(), carrier)
    : context.active();
  return context.with(parent, () =>
    trace.getTracer("tx-worker").startActiveSpan(name, async (span) => {
      try {
        return await action();
      } catch (error) {
        span.recordException(safeError(error));
        span.setStatus({ code: 2, message: errorText(error) });
        throw error;
      } finally {
        span.end();
      }
    }),
  );
}

/** The trace of the running activity, so that Effect programs can continue it. */
export function nativeTrace(): TraceCarrier | undefined {
  const headers: Record<string, string> = {};
  propagation.inject(context.active(), headers);
  return traceCarrier(new Headers(headers));
}

export function nativeActivityOutcome(
  outcome: "succeeded" | "awaiting_approval" | "failed",
) {
  trace.getActiveSpan()?.setAttribute("temporal.activity.outcome", outcome);
}

/** Approval is a later invocation, linked to the resumed activity without replacing its job parent. */
export function linkNativeSpan(carrier?: TraceCarrier) {
  if (!carrier) return;
  const valid = traceCarrier(new Headers({ ...carrier }));
  if (!valid) return;
  const [, traceId, spanId, flags] = valid.traceparent.split("-");
  const span = trace.getActiveSpan();
  span?.addLink({
    context: {
      traceId,
      spanId,
      traceFlags: flags === "01" ? 1 : 0,
      isRemote: true,
    },
  });
  span?.setAttributes({
    "temporal.approval.trace_id": traceId,
    "temporal.approval.span_id": spanId,
  });
}
