import { DomainErrorCode } from "./errors";
import { printing, safeLogger } from "./logger";
import { errorText } from "./safe-errors";
import { safeTracer } from "./safe-tracer";
import { sentryLogger, type SentryConfig } from "./sentry";
import { reportTelemetryExport } from "./telemetry-diagnostics";
import { isLocalhostUrl } from "./url";
import {
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Logger,
  ManagedRuntime,
  Metric,
  Option,
  Predicate,
  References,
  Schema,
  Tracer,
} from "effect";
import {
  OtlpExporter,
  OtlpLogger,
  OtlpMetrics,
  OtlpSerialization,
  OtlpTracer,
} from "effect/observability";
import { FetchHttpClient, HttpClient } from "effect/http";

export interface TraceCarrier {
  traceparent: string;
  tracestate?: string;
}

export interface TelemetryConfig extends SentryConfig {
  OTEL_EXPORTER_OTLP_ENDPOINT?: string;
  OTEL_ACCESS_CLIENT_ID?: string;
  OTEL_ACCESS_CLIENT_SECRET?: string;
  OTEL_ALLOW_INSECURE_INTERNAL?: string;
  POSTHOG_API_KEY?: string;
  POSTHOG_HOST?: string;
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
  const { traceId, spanId, sampled } = yield* Effect.currentSpan;
  const tracestate = yield* TraceState;
  return {
    traceparent: `00-${traceId}-${spanId}-${sampled ? "01" : "00"}`,
    ...(tracestate ? { tracestate } : {}),
  };
}).pipe(Effect.catchTag("NoSuchElementError", () => Effect.succeed(null)));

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

const isDomainErrorCode = Schema.is(DomainErrorCode);

/** Export a bounded category, never an exception message or a user-controlled tag. */
export function failureCategory<E>(cause: Cause.Cause<E>) {
  if (Cause.hasInterruptsOnly(cause)) return "interrupted";
  if (Cause.hasDies(cause)) return "defect";
  const error = Option.getOrUndefined(Cause.findErrorOption(cause));
  return Predicate.hasProperty(error, "code") && isDomainErrorCode(error.code)
    ? error.code
    : "failure";
}

/**
 * What prints and sends the signals, once for each configuration. It lives as long as the process
 * and sends in the background, so no operation waits for it.
 */
const outlets = new Map<string, ManagedRuntime.ManagedRuntime<never, never>>();

/** Sends what is still waiting. Call it before the process ends. */
export async function closeTelemetry(): Promise<void> {
  const open = [...outlets.values()];
  outlets.clear();
  await Promise.all(open.map((running) => running.dispose()));
}

const otlpSignalFromUrl = (url: string): "traces" | "metrics" | "logs" => {
  const { pathname } = new URL(url);
  if (pathname.endsWith("/v1/traces")) return "traces";
  if (pathname.endsWith("/v1/metrics")) return "metrics";
  return "logs";
};

const reportTelemetryHttpResponse = (response: {
  readonly status: number;
  readonly request: { readonly url: string };
}) =>
  Effect.sync(() => {
    if (response.status < 400) return;
    reportTelemetryExport(
      otlpSignalFromUrl(response.request.url),
      `HTTP ${response.status}`,
    );
  });

const reportTelemetryHttpError = <E>(error: E) =>
  Effect.sync(() => reportTelemetryExport("all", errorText(error)));

const instrumentTelemetryClient = (client: HttpClient.HttpClient) =>
  client.pipe(
    // Without a limit, a collector that never answers would hold up every later batch.
    HttpClient.timeout("10 seconds"),
    HttpClient.transformResponse((response) =>
      response.pipe(
        Effect.tap(reportTelemetryHttpResponse),
        Effect.tapError(reportTelemetryHttpError),
      ),
    ),
  );

const telemetryHttpClientLayer = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(HttpClient.HttpClient, instrumentTelemetryClient),
).pipe(Layer.provide(FetchHttpClient.layer));

const SINGLE_LABEL_HOST_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const INTERNAL_HOST_SUFFIXES = [
  ".internal",
  ".local",
  ".svc",
  ".cluster.local",
] as const;

function isPrivateIpv4(host: string): boolean {
  const match = IPV4_PATTERN.exec(host);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((octet) => octet > 255)) return false;
  const [a, b] = octets;
  if (a === 127 || a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return a === 192 && b === 168;
}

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
  return isPrivateIpv4(host);
}

/** Validate and return an allowed OTLP collector URL, rejecting unsafe plaintext external HTTP and non-HTTP(S) schemes. */
export function resolveAllowedOtlpUrl(
  config: TelemetryConfig,
): URL | undefined {
  const endpoint = URL.parse(config.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() ?? "");
  if (endpoint?.protocol === "https:") return endpoint;
  if (endpoint?.protocol !== "http:") return undefined;
  if (
    isLocalhostUrl(endpoint) ||
    endpoint.hostname.toLowerCase() === "otel-collector"
  ) {
    return endpoint;
  }
  return config.OTEL_ALLOW_INSECURE_INTERNAL === "true" &&
    isInternalOtlpHostname(endpoint.hostname)
    ? endpoint
    : undefined;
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

/** Where the signals of a program go: the output, Sentry and, when there is one, a collector. */
const outletsOf = (config: TelemetryConfig) =>
  Effect.suspend(() => {
    const endpoint = resolveAllowedOtlpUrl(config);
    if (config.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() && !endpoint)
      reportTelemetryExport("all", "OTEL_EXPORTER_OTLP_ENDPOINT is not allowed");
    const headers = (endpoint && resolveOtlpHeaders(endpoint, config)) ?? {};
    const { SENTRY_DSN, SENTRY_SPOTLIGHT } = config;
    const resource = {
      serviceName: config.OTEL_SERVICE_NAME ?? "tx-agent-kit",
      serviceVersion: config.RELEASE_COMMIT ?? "development",
      attributes: {
        "deployment.environment.name": config.ENVIRONMENT ?? "local",
        "service.instance.id": (instanceId ??= crypto.randomUUID()),
      },
    };
    const key = JSON.stringify([endpoint, headers, resource, SENTRY_DSN, SENTRY_SPOTLIGHT]);
    const open = outlets.get(key);
    if (open) return open.contextEffect;

    const shared = {
      resource,
      headers,
      // A process that stops waits this long for a collector that does not answer.
      shutdownTimeout: "3 seconds" as const,
      exportInterval: "5 seconds" as const,
      maxBatchSize: 128,
    };
    const baseUrl = endpoint?.toString().replace(/\/$/, "");
    const collector = baseUrl && {
      logger: OtlpLogger.make({ ...shared, url: `${baseUrl}/v1/logs` }).pipe(
        Effect.map(safeLogger),
      ),
      metrics: OtlpMetrics.layer({
        ...shared,
        url: `${baseUrl}/v1/metrics`,
        exportInterval: "30 seconds",
        temporality: "cumulative",
      }),
      traces: Layer.effect(
        Tracer.Tracer,
        OtlpTracer.make({ ...shared, url: `${baseUrl}/v1/traces` }).pipe(Effect.map(safeTracer)),
      ).pipe(Layer.provide(OtlpExporter.layerFlusher)),
    };
    const log = Logger.layer(
      [sentryLogger(config), ...(collector ? [collector.logger] : [])],
      { mergeWithExisting: true },
    ).pipe(
      Layer.provideMerge(Layer.succeedContext(printing(config.ENVIRONMENT))),
      Layer.provide(OtlpExporter.layerFlusher),
    );
    // Side by side, so that closing them takes one shutdown timeout and not one after the other.
    const signals = collector ? Layer.mergeAll(log, collector.metrics, collector.traces) : log;

    const opened = ManagedRuntime.make(
      signals.pipe(
        Layer.provideMerge(Layer.succeed(Metric.MetricRegistry, new Map())),
        Layer.provide(OtlpSerialization.layerJson),
        Layer.provide(telemetryHttpClientLayer),
      ),
    );
    outlets.set(key, opened);
    return opened.contextEffect;
  });

/** Makes a whole process log to the same places as the operations in it. */
export const logging =
  (config: TelemetryConfig) =>
  <A, E, R>(program: Effect.Effect<A, E, R>) =>
    Effect.flatMap(outletsOf(config), (services) =>
      Effect.provide(
        program,
        Context.pick(Logger.CurrentLoggers, References.MinimumLogLevel)(services),
      ),
    );

/** Logs to the same places from outside a program, such as from the callback of a library. */
export const writeLog = (config: TelemetryConfig, entry: Effect.Effect<void>): Promise<void> =>
  Effect.runPromise(logging(config)(entry));

/**
 * Traces an operation and counts its calls, its failures and its time. It logs nothing, because
 * whoever handles a failure does. The metric labels are names from our code: never an ID or an input.
 */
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
  return Effect.flatMap(outletsOf(config), (services) => Effect.provide(traced, services));
}
