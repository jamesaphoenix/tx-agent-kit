import { redactTelemetry } from "./safe-errors";
import type { TraceCarrier } from "./telemetry";
import { isLocalhostUrl } from "./url";

export const DEFAULT_SPOTLIGHT_URL = "http://127.0.0.1:8969/stream";

export interface SentryConfig {
  readonly SENTRY_DSN?: string;
  readonly SENTRY_SPOTLIGHT?: string;
  readonly ENVIRONMENT?: string;
  readonly RELEASE_COMMIT?: string;
  readonly OTEL_SERVICE_NAME?: string;
}

export interface ParsedSentryDsn {
  readonly publicKey: string;
  readonly envelopeUrl: string;
}

export interface ServerErrorCaptureInput {
  readonly errorType: string;
  readonly message: string;
  readonly stack?: string;
  readonly route?: string;
  readonly method?: string;
  readonly statusCode?: number;
  readonly trace?: TraceCarrier | null;
  readonly tags?: Readonly<Record<string, string>>;
}

export type SentryFetch = (
  input: string,
  init: {
    readonly method: "POST";
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
    readonly signal: AbortSignal;
  },
) => Promise<{ readonly ok: boolean }>;

/** Parse a Sentry DSN into its public key and Envelope ingest endpoint. */
export function parseSentryDsn(rawDsn?: string): ParsedSentryDsn | null {
  const trimmed = rawDsn?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    const publicKey = url.username.trim();
    if (!publicKey) return null;
    const isSecure =
      url.protocol === "https:" ||
      (url.protocol === "http:" && isLocalhostUrl(url));
    if (!isSecure) return null;
    const segments = url.pathname.split("/").filter((part) => part.length > 0);
    if (segments.length === 0) return null;
    const projectId = segments[segments.length - 1];
    if (!projectId || !/^\d+$/.test(projectId)) return null;
    const prefix =
      segments.length > 1 ? `/${segments.slice(0, -1).join("/")}` : "";
    return {
      publicKey,
      envelopeUrl: `${url.origin}${prefix}/api/${projectId}/envelope/`,
    };
  } catch {
    return null;
  }
}

function parseTraceContext(
  carrier?: TraceCarrier | null,
): { readonly trace_id: string; readonly span_id: string } | undefined {
  if (!carrier) return undefined;
  const parts = carrier.traceparent.split("-");
  if (parts.length < 4) return undefined;
  const traceId = parts[1];
  const spanId = parts[2];
  if (!traceId || !spanId) return undefined;
  return { trace_id: traceId, span_id: spanId };
}

function buildSentryEnvelope(
  config: SentryConfig,
  input: ServerErrorCaptureInput,
  dsn?: string,
): { readonly eventId: string; readonly body: string } {
  const eventId = crypto.randomUUID().replace(/-/g, "");
  const sentAt = new Date().toISOString();
  const safeMessage = redactTelemetry(input.message);
  const safeStack = input.stack ? redactTelemetry(input.stack) : undefined;
  const traceContext = parseTraceContext(input.trace);

  const tags: Record<string, string> = {
    ...(input.route ? { "http.route": input.route } : {}),
    ...(input.method ? { "http.method": input.method } : {}),
    ...(input.statusCode !== undefined
      ? { "http.status_code": String(input.statusCode) }
      : {}),
    ...(config.OTEL_SERVICE_NAME ? { service: config.OTEL_SERVICE_NAME } : {}),
    ...input.tags,
  };

  const eventPayload = {
    event_id: eventId,
    timestamp: Date.now() / 1000,
    platform: "javascript",
    level: "error",
    environment: config.ENVIRONMENT ?? "local",
    ...(config.RELEASE_COMMIT ? { release: config.RELEASE_COMMIT } : {}),
    ...(config.OTEL_SERVICE_NAME
      ? { server_name: config.OTEL_SERVICE_NAME }
      : {}),
    tags,
    exception: {
      values: [
        {
          type: input.errorType || "Error",
          value: safeMessage,
        },
      ],
    },
    ...(safeStack ? { extra: { stack: safeStack } } : {}),
    ...(traceContext ? { contexts: { trace: traceContext } } : {}),
  };

  const envelopeHeader = JSON.stringify({
    event_id: eventId,
    sent_at: sentAt,
    ...(dsn ? { dsn } : {}),
    sdk: { name: "tx-agent-kit.sentry-envelope", version: "0.1.0" },
  });
  const itemHeader = JSON.stringify({
    type: "event",
    content_type: "application/json",
  });
  const itemPayload = JSON.stringify(eventPayload);

  return {
    eventId,
    body: `${envelopeHeader}\n${itemHeader}\n${itemPayload}`,
  };
}

/**
 * Send one server-side exception event to Sentry (and/or local Spotlight) via
 * the standard Sentry Envelope HTTP API. Portable across Node.js and Cloudflare
 * Workers with zero platform-specific SDK dependencies. No-op when neither
 * `SENTRY_DSN` nor `SENTRY_SPOTLIGHT=true` is configured, and never throws.
 */
export async function captureServerException(
  config: SentryConfig,
  input: ServerErrorCaptureInput,
  fetchImpl?: SentryFetch,
): Promise<string | null> {
  const parsedDsn = parseSentryDsn(config.SENTRY_DSN);
  const spotlightEnabled =
    config.SENTRY_SPOTLIGHT?.trim().toLowerCase() === "true";

  if (!parsedDsn && !spotlightEnabled) {
    return null;
  }

  const envelope = buildSentryEnvelope(
    config,
    input,
    parsedDsn ? config.SENTRY_DSN?.trim() : undefined,
  );
  const transport: SentryFetch =
    fetchImpl ??
    ((url, init) => globalThis.fetch(url, init));

  const deliveries: Array<Promise<void>> = [];

  if (parsedDsn) {
    deliveries.push(
      transport(parsedDsn.envelopeUrl, {
        method: "POST",
        headers: {
          "content-type": "application/x-sentry-envelope",
          "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${parsedDsn.publicKey}, sentry_client=tx-agent-kit/0.1.0`,
        },
        body: envelope.body,
        signal: AbortSignal.timeout(2000),
      })
        .then(() => undefined)
        .catch(() => undefined),
    );
  }

  if (spotlightEnabled) {
    deliveries.push(
      transport(DEFAULT_SPOTLIGHT_URL, {
        method: "POST",
        headers: {
          "content-type": "application/x-sentry-envelope",
        },
        body: envelope.body,
        signal: AbortSignal.timeout(1000),
      })
        .then(() => undefined)
        .catch(() => undefined),
    );
  }

  await Promise.all(deliveries);
  return envelope.eventId;
}
