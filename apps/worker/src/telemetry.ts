import { context, propagation, trace } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { Resource } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { OpenTelemetryPlugin } from "@temporalio/interceptors-opentelemetry";
import { OpenTelemetryWorkflowClientInterceptor } from "@temporalio/interceptors-opentelemetry/lib/client";
import {
  closeTelemetry,
  observedCallback,
  resolveAllowedOtlpUrl,
  resolveOtlpHeaders,
  traceCarrier,
  type TelemetryConfig,
  type TraceCarrier,
} from "@tx-agent-kit/runtime";
import type { RuntimeOptions } from "@temporalio/worker";
import type { WorkerEnvironment } from "./config";
import { safeTraceExporter } from "./trace-exporter";

function readProcessTelemetryConfig(
  environment: WorkerEnvironment,
): TelemetryConfig {
  const {
    OTEL_EXPORTER_OTLP_ENDPOINT,
    OTEL_ACCESS_CLIENT_ID,
    OTEL_ACCESS_CLIENT_SECRET,
    OTEL_ALLOW_INSECURE_INTERNAL,
    OTEL_SERVICE_NAME,
    OTEL_SERVICE_VERSION,
    ENVIRONMENT,
  } = process.env;
  return {
    ...(OTEL_EXPORTER_OTLP_ENDPOINT !== undefined
      ? { OTEL_EXPORTER_OTLP_ENDPOINT }
      : {}),
    ...(OTEL_ACCESS_CLIENT_ID !== undefined ? { OTEL_ACCESS_CLIENT_ID } : {}),
    ...(OTEL_ACCESS_CLIENT_SECRET !== undefined
      ? { OTEL_ACCESS_CLIENT_SECRET }
      : {}),
    ...(OTEL_ALLOW_INSECURE_INTERNAL !== undefined
      ? { OTEL_ALLOW_INSECURE_INTERNAL }
      : {}),
    ...(OTEL_SERVICE_NAME !== undefined ? { OTEL_SERVICE_NAME } : {}),
    ...(OTEL_SERVICE_VERSION !== undefined ? { OTEL_SERVICE_VERSION } : {}),
    ENVIRONMENT: ENVIRONMENT ?? environment,
  };
}

/** Node's AsyncLocalStorage context manager isolates concurrent activities and dispatches. */
export async function nativeTelemetry(
  environment: WorkerEnvironment = "local",
  component: "worker" | "dispatcher" | "rendering" | "agent-runtime" = "worker",
) {
  const projectSlug = process.env.PROJECT_SLUG ?? "tx-agent-kit";
  process.env.ENVIRONMENT ??= environment;
  process.env.OTEL_SERVICE_NAME ??= `${projectSlug}-${environment}-${component}`;
  const telemetryConfig = readProcessTelemetryConfig(environment);
  const allowedEndpoint = resolveAllowedOtlpUrl(telemetryConfig);
  const instanceId = crypto.randomUUID();
  const resource = new Resource({
    "service.name": process.env.OTEL_SERVICE_NAME,
    "service.version": process.env.OTEL_SERVICE_VERSION ?? "development",
    "service.instance.id": instanceId,
    "deployment.environment.name": process.env.ENVIRONMENT,
  });
  const headers = allowedEndpoint
    ? resolveOtlpHeaders(allowedEndpoint, telemetryConfig)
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
                "service.name": process.env.OTEL_SERVICE_NAME,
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
      await Promise.all([sdk?.shutdown(), closeTelemetry()]);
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
        span.setStatus({ code: 2 });
        throw error;
      } finally {
        span.end();
      }
    }),
  );
}

export function nativeTraceHeaders(): Record<string, string> {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier;
}

export function nativeActivityOutcome(
  outcome: "succeeded" | "awaiting_approval" | "failed",
) {
  trace.getActiveSpan()?.setAttribute("temporal.activity.outcome", outcome);
}

/** Activity boundary: correlated logs and metrics for background and Temporal operations. */
export function observeNative<A>(name: string, action: () => Promise<A>) {
  const {
    OTEL_EXPORTER_OTLP_ENDPOINT,
    OTEL_ACCESS_CLIENT_ID,
    OTEL_ACCESS_CLIENT_SECRET,
    OTEL_ALLOW_INSECURE_INTERNAL,
    OTEL_SERVICE_NAME,
    OTEL_SERVICE_VERSION,
    ENVIRONMENT,
  } = process.env;
  return observedCallback(
    name,
    {
      ...(OTEL_EXPORTER_OTLP_ENDPOINT !== undefined
        ? { OTEL_EXPORTER_OTLP_ENDPOINT }
        : {}),
      ...(OTEL_ACCESS_CLIENT_ID !== undefined ? { OTEL_ACCESS_CLIENT_ID } : {}),
      ...(OTEL_ACCESS_CLIENT_SECRET !== undefined
        ? { OTEL_ACCESS_CLIENT_SECRET }
        : {}),
      ...(OTEL_ALLOW_INSECURE_INTERNAL !== undefined
        ? { OTEL_ALLOW_INSECURE_INTERNAL }
        : {}),
      ...(OTEL_SERVICE_NAME !== undefined ? { OTEL_SERVICE_NAME } : {}),
      ...(OTEL_SERVICE_VERSION !== undefined ? { OTEL_SERVICE_VERSION } : {}),
      ...(ENVIRONMENT !== undefined ? { ENVIRONMENT } : {}),
    },
    traceCarrier(new Headers(nativeTraceHeaders())),
    action,
  );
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
