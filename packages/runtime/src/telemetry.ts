import { safeOtlpSerialization } from "./telemetry-serialization";
import { reportTelemetryExport } from "./telemetry-diagnostics";
import { isLocalhostUrl } from "./url";
import {
  Array as Arr,
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Logger,
  ManagedRuntime,
  Metric,
  Option,
  Tracer,
} from "effect";
import { OtlpExporter, OtlpLogger, OtlpMetrics, OtlpTracer } from "effect/observability";
import { FetchHttpClient, HttpClient } from "effect/http";

export interface TraceCarrier {
  traceparent: string;
  tracestate?: string;
}

export interface TelemetryConfig {
  OTEL_EXPORTER_OTLP_ENDPOINT?: string;
  OTEL_ACCESS_CLIENT_ID?: string;
  OTEL_ACCESS_CLIENT_SECRET?: string;
  OTEL_SERVICE_NAME?: string;
  OTEL_SERVICE_VERSION?: string;
  OTEL_ALLOW_INSECURE_INTERNAL?: string;
  allowInsecureInternal?: boolean;
  ENVIRONMENT?: string;
  RELEASE_COMMIT?: string;
  POSTHOG_API_KEY?: string;
  POSTHOG_HOST?: string;
  SENTRY_DSN?: string;
  SENTRY_SPOTLIGHT?: string;
}

export const TraceState = Context.Reference<string>(
  "@tx-agent-kit/TraceState",
  { defaultValue: () => "" },
);

/** Reject malformed/unbounded remote context before constructing an external span. */
export function traceCarrier(
  headers: Pick<Headers, "get">,
): TraceCarrier | undefined {
  const value = headers.get("traceparent");
  if (
    !value ||
    !/^00-(?!0{32})[0-9a-f]{32}-(?!0{16})[0-9a-f]{16}-0[01]$/.test(value)
  )
    return undefined;
  const state = headers.get("tracestate");
  return {
    traceparent: value,
    ...(state && state.length <= 512 && /^[\x20-\x7e]+$/.test(state)
      ? { tracestate: state }
      : {}),
  };
}

export const currentTrace = Effect.gen(function* () {
  const span = yield* Effect.currentSpan.pipe(Effect.option);
  if (Option.isNone(span)) return null;
  const tracestate = yield* TraceState;
  return {
    traceparent: `00-${span.value.traceId}-${span.value.spanId}-${span.value.sampled ? "01" : "00"}`,
    ...(tracestate ? { tracestate } : {}),
  };
});

export function continueTrace<A, E, R>(
  program: Effect.Effect<A, E, R>,
  carrier?: TraceCarrier | null,
) {
  if (!carrier) return program;
  const [, traceId, spanId, flags] = carrier.traceparent.split("-");
  const valid = traceCarrier(new Headers({ ...carrier }));
  return valid
    ? program.pipe(
        Effect.withParentSpan(
          Tracer.externalSpan({ traceId, spanId, sampled: flags === "01" }),
        ),
        Effect.provideService(TraceState, valid.tracestate ?? ""),
      )
    : program;
}

let instanceId: string | undefined;

const invocations = Metric.counter("application.invocations", {
  incremental: true,
});
const failures = Metric.counter("application.failures", { incremental: true });
const duration = Metric.histogram("application.duration", {
  // Quantiles never read above the last bucket, so it sits above the 30s outbox-age alert.
  boundaries: [1, 5, 10, 25, 50, 100, 250, 500, 1000, 5000, 30000, 60000],
});

/** Export a bounded category, never an exception message or a user-controlled tag. */
export function failureCategory<E>(cause: Cause.Cause<E>) {
  if (Cause.hasInterruptsOnly(cause)) return "interrupted";
  if (Cause.hasDies(cause)) return "defect";
  const error = Cause.findErrorOption(cause);
  const code =
    Option.isSome(error) &&
    typeof error.value === "object" &&
    error.value !== null &&
    "code" in error.value
      ? error.value.code
      : undefined;
  switch (code) {
    case "invalid":
    case "unauthorized":
    case "forbidden":
    case "not_found":
    case "conflict":
    case "unavailable":
      return code;
    default:
      return "failure";
  }
}

/**
 * The running exporters, one set for each place telemetry goes to. They live as long as the process
 * and send in the background, so no operation waits for them.
 */
const exporters = new Map<string, ManagedRuntime.ManagedRuntime<never, never>>();

/** Send what is still waiting, then stop the exporters. Call it before the process ends. */
export async function closeTelemetry(): Promise<void> {
  const open = [...exporters.values()];
  exporters.clear();
  await Promise.all(open.map((running) => running.dispose()));
}

const telemetryHttpClientLayer = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(HttpClient.HttpClient, (client) =>
    client.pipe(
      // Without a limit, a collector that never answers would hold up every later batch.
      HttpClient.timeout("10 seconds"),
      HttpClient.transformResponse((response) =>
        response.pipe(
          Effect.tap((response) =>
            Effect.sync(() => {
              if (response.status < 400) return;
              const path = new URL(response.request.url).pathname;
              const signal = path.endsWith("/v1/traces")
                ? "traces"
                : path.endsWith("/v1/metrics")
                  ? "metrics"
                  : "logs";
              const reason =
                response.status === 401 || response.status === 403
                  ? "unauthorized"
                  : response.status === 429
                    ? "rate_limited"
                    : response.status >= 500
                      ? "unavailable"
                      : "rejected";
              reportTelemetryExport(signal, reason);
            }),
          ),
          Effect.tapError(() =>
            Effect.sync(() => reportTelemetryExport("transport", "network")),
          ),
        ),
      ),
    ),
  ),
).pipe(Layer.provide(FetchHttpClient.layer));

const SINGLE_LABEL_HOST_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const INTERNAL_HOST_SUFFIXES = [
  ".internal",
  ".local",
  ".svc",
  ".cluster.local",
] as const;

function isInternalOtlpHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (!host) return false;
  if (!host.includes(".") && SINGLE_LABEL_HOST_PATTERN.test(host)) {
    return true;
  }
  if (
    INTERNAL_HOST_SUFFIXES.some(
      (suffix) => host.length > suffix.length && host.endsWith(suffix),
    )
  ) {
    return true;
  }
  const ipv4 = IPV4_PATTERN.exec(host);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    const c = Number(ipv4[3]);
    const d = Number(ipv4[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) return false;
    if (a === 127 || a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

/** Validate and return an allowed OTLP collector URL, rejecting unsafe plaintext external HTTP and non-HTTP(S) schemes. */
export function resolveAllowedOtlpUrl(
  config: TelemetryConfig,
): URL | undefined {
  const raw = config.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  if (!raw) return undefined;
  let endpoint: URL;
  try {
    endpoint = new URL(raw);
  } catch {
    return undefined;
  }
  if (endpoint.protocol === "https:") return endpoint;
  if (endpoint.protocol !== "http:") return undefined;
  if (
    isLocalhostUrl(endpoint) ||
    endpoint.hostname.toLowerCase() === "otel-collector"
  ) {
    return endpoint;
  }
  const allowInsecureInternal =
    config.allowInsecureInternal !== undefined
      ? config.allowInsecureInternal
      : config.OTEL_ALLOW_INSECURE_INTERNAL !== undefined
        ? config.OTEL_ALLOW_INSECURE_INTERNAL === "true"
        : typeof process !== "undefined" &&
          process.env?.OTEL_ALLOW_INSECURE_INTERNAL === "true";
  if (allowInsecureInternal && isInternalOtlpHostname(endpoint.hostname)) {
    return endpoint;
  }
  return undefined;
}

/** Return Cloudflare Access service-token headers only when exporting over HTTPS with non-empty credentials. */
export function resolveOtlpHeaders(
  endpoint: URL,
  config: TelemetryConfig,
): Record<string, string> | undefined {
  if (endpoint.protocol !== "https:") return undefined;
  const clientId = config.OTEL_ACCESS_CLIENT_ID?.trim();
  const clientSecret = config.OTEL_ACCESS_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return undefined;
  return {
    "CF-Access-Client-Id": clientId,
    "CF-Access-Client-Secret": clientSecret,
  };
}

/** The exporters for this configuration, started at first use, or undefined when telemetry is off. */
function runningExporters(config: TelemetryConfig) {
  const endpoint = resolveAllowedOtlpUrl(config);
  if (!endpoint) return undefined;

  const baseUrl = endpoint.toString().replace(/\/$/, "");
  const destination = {
    resource: {
      serviceName: config.OTEL_SERVICE_NAME ?? "tx-agent-kit",
      serviceVersion: config.OTEL_SERVICE_VERSION ?? "development",
      attributes: {
        "deployment.environment.name": config.ENVIRONMENT ?? "local",
        "service.instance.id": (instanceId ??= crypto.randomUUID()),
      },
    },
    headers: resolveOtlpHeaders(endpoint, config) ?? {},
  };
  const key = JSON.stringify([baseUrl, destination]);
  const running = exporters.get(key);
  if (running) return running;

  const shared = {
    ...destination,
    // The worker gives its last send 5 seconds before it exits.
    shutdownTimeout: "3 seconds" as const,
    exportInterval: "5 seconds" as const,
    maxBatchSize: 128,
  };

  const safeLogger = OtlpLogger.make({
    ...shared,
    url: `${baseUrl}/v1/logs`,
  }).pipe(
    Effect.map((logger) =>
      Logger.make((options) =>
        logger.log({
          ...options,
          cause: Cause.empty,
          message: Arr.isArray(options.message)
            ? options.message
                .filter((value) => typeof value === "string")
                .map(redactTelemetry)
            : typeof options.message === "string"
              ? redactTelemetry(options.message)
              : "Structured diagnostic omitted",
        }),
      ),
    ),
  );

  // Side by side, so that closing them takes one shutdown timeout and not one after the other.
  const signals = Layer.mergeAll(
    Logger.layer([safeLogger], { mergeWithExisting: false }).pipe(
      Layer.provide(OtlpExporter.layerFlusher),
    ),
    OtlpMetrics.layer({
      ...shared,
      url: `${baseUrl}/v1/metrics`,
      exportInterval: "30 seconds",
      temporality: "cumulative",
    }),
    OtlpTracer.layer({ ...shared, url: `${baseUrl}/v1/traces` }),
  );

  const started = ManagedRuntime.make(
    signals.pipe(
      Layer.provideMerge(Layer.succeed(Metric.MetricRegistry, new Map())),
      Layer.provide(safeOtlpSerialization),
      Layer.provide(telemetryHttpClientLayer),
    ),
  );
  exporters.set(key, started);
  return started;
}

/** An allowlist keeps tenant IDs, URLs, inputs and provider payloads out of metric labels. */
export function observe<A, E, R>(
  program: Effect.Effect<A, E, R>,
  name: string,
  config: TelemetryConfig,
  carrier?: TraceCarrier | null,
) {
  const instrumented = Effect.gen(function* () {
    const started = Date.now();
    yield* Metric.update(
      Metric.withAttributes(invocations, { operation: name }),
      1,
    );
    yield* Effect.logInfo("Operation started");
    return yield* program.pipe(
      Effect.onExit((exit) =>
        Effect.gen(function* () {
          const outcome = Exit.isSuccess(exit)
            ? "success"
            : failureCategory(exit.cause);
          if (outcome !== "success" && outcome !== "interrupted")
            yield* Metric.update(
              Metric.withAttributes(failures, {
                operation: name,
                "error.code": outcome,
              }),
              1,
            );
          yield* Effect.annotateCurrentSpan({
            "operation.outcome": outcome,
            ...(outcome === "success" ? {} : { "error.type": outcome }),
          });
          yield* Metric.update(
            Metric.withAttributes(duration, { operation: name }),
            Date.now() - started,
          );
          const log =
            outcome === "success"
              ? Effect.logInfo("Operation succeeded")
              : outcome === "interrupted"
                ? Effect.logInfo("Operation interrupted")
                : ["defect", "unavailable", "failure"].includes(outcome)
                  ? Effect.logError("Operation failed")
                  : Effect.logWarning("Operation rejected");
          yield* log.pipe(
            Effect.annotateLogs({
              "operation.outcome": outcome,
              ...(outcome === "success" ? {} : { "error.code": outcome }),
            }),
          );
        }),
      ),
    );
  }).pipe(
    Effect.withSpan(name, {
      kind: name === "http.request" ? "server" : "internal",
    }),
    Effect.annotateLogs({ operation: name }),
  );
  const traced = continueTrace(instrumented, carrier);
  const running = runningExporters(config);
  return running
    ? Effect.flatMap(running.contextEffect, (services) => Effect.provide(traced, services))
    : traced;
}

export function redactTelemetry(value: string) {
  return value
    .replace(/(bearer\s+)[^\s]+/gi, "$1[REDACTED]")
    .replace(
      /((?:api[_-]?key|secret|password|token)\s*[:=]\s*)[^\s,}]+/gi,
      "$1[REDACTED]",
    )
    .slice(0, 4096);
}
