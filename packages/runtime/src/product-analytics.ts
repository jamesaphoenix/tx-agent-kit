import { isLocalhostUrl } from "./url";

export const DEFAULT_POSTHOG_HOST = "https://eu.i.posthog.com";

export interface ProductAnalyticsConfig {
  readonly POSTHOG_API_KEY?: string;
  readonly POSTHOG_HOST?: string;
  readonly ENVIRONMENT?: string;
  readonly OTEL_SERVICE_NAME?: string;
}

export type ServerAnalyticsPropertyValue = string | number | boolean | null;

export interface ServerAnalyticsEvent {
  readonly event: string;
  readonly distinctId: string;
  readonly properties?: Readonly<Record<string, ServerAnalyticsPropertyValue>>;
  readonly groups?: Readonly<Record<string, string>>;
  readonly timestamp?: string;
}

export type AnalyticsFetch = (
  input: string,
  init: {
    readonly method: "POST";
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
    readonly signal: AbortSignal;
  },
) => Promise<{ readonly ok: boolean }>;

/** Resolve a valid PostHog ingestion host, defaulting to EU Cloud. */
export function resolvePostHogHost(rawHost?: string): string {
  const candidate = rawHost?.trim();
  if (!candidate) return DEFAULT_POSTHOG_HOST;
  try {
    const url = new URL(candidate);
    if (
      url.protocol === "https:" ||
      (url.protocol === "http:" && isLocalhostUrl(url))
    ) {
      return url.origin;
    }
    return DEFAULT_POSTHOG_HOST;
  } catch {
    return DEFAULT_POSTHOG_HOST;
  }
}

/**
 * Send one server-side product analytics event to PostHog's HTTP `/capture/`
 * endpoint. Works identically on Node.js and Cloudflare Workers with zero
 * platform-specific SDK dependencies. No-op when `POSTHOG_API_KEY` is unset,
 * and never throws into application callers.
 */
export async function captureServerEvent(
  config: ProductAnalyticsConfig,
  input: ServerAnalyticsEvent,
  fetchImpl?: AnalyticsFetch,
): Promise<boolean> {
  const apiKey = config.POSTHOG_API_KEY?.trim();
  if (!apiKey) return false;
  const eventName = input.event.trim();
  const distinctId = input.distinctId.trim();
  if (!eventName || !distinctId) return false;

  const host = resolvePostHogHost(config.POSTHOG_HOST);
  const properties: Record<string, ServerAnalyticsPropertyValue | Readonly<Record<string, string>>> = {
    $lib: "tx-agent-kit-server",
    ...(config.ENVIRONMENT ? { environment: config.ENVIRONMENT } : {}),
    ...(config.OTEL_SERVICE_NAME ? { service: config.OTEL_SERVICE_NAME } : {}),
    ...input.properties,
    ...(input.groups && Object.keys(input.groups).length > 0
      ? { $groups: input.groups }
      : {}),
  };

  const payload = {
    api_key: apiKey,
    event: eventName,
    distinct_id: distinctId,
    properties,
    ...(input.timestamp ? { timestamp: input.timestamp } : {}),
  };

  const transport: AnalyticsFetch =
    fetchImpl ??
    ((url, init) => globalThis.fetch(url, init));

  try {
    const response = await transport(`${host}/capture/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(3000),
    });
    return response.ok;
  } catch {
    return false;
  }
}
