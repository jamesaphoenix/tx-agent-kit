import { Effect } from "effect";
import { attempt } from "./attempt";
import { failure } from "./errors";
import { isLocalhostUrl } from "./url";

export const DEFAULT_POSTHOG_HOST = "https://eu.i.posthog.com";

interface ProductAnalyticsConfig {
  readonly POSTHOG_API_KEY?: string;
  readonly POSTHOG_HOST?: string;
  readonly ENVIRONMENT?: string;
  readonly OTEL_SERVICE_NAME?: string;
}

interface ServerAnalyticsEvent {
  readonly event: string;
  readonly distinctId: string;
  readonly properties?: Readonly<Record<string, string | number | boolean | null>>;
  readonly groups?: Readonly<Record<string, string>>;
}

/** Resolve a valid PostHog ingestion host, defaulting to EU Cloud. */
export function resolvePostHogHost(rawHost = ""): string {
  const url = URL.parse(rawHost.trim());
  if (url?.protocol === "https:" || (url?.protocol === "http:" && isLocalhostUrl(url)))
    return url.origin;
  return DEFAULT_POSTHOG_HOST;
}

/**
 * Sends one event to PostHog, unless `POSTHOG_API_KEY` is missing. It never fails, because no work
 * should stop for analytics. The log says which event was lost, and why.
 */
export const captureServerEvent = (
  config: ProductAnalyticsConfig,
  { event, distinctId, properties, groups }: ServerAnalyticsEvent,
  transport: typeof fetch = fetch,
): Effect.Effect<void> => {
  const apiKey = config.POSTHOG_API_KEY?.trim();
  if (!apiKey) return Effect.void;
  const payload = {
    api_key: apiKey,
    event,
    distinct_id: distinctId,
    properties: {
      $lib: "tx-agent-kit-server",
      environment: config.ENVIRONMENT,
      service: config.OTEL_SERVICE_NAME,
      ...properties,
      $groups: groups,
    },
  };
  return Effect.gen(function* () {
    const { ok, status } = yield* attempt(() =>
      transport(`${resolvePostHogHost(config.POSTHOG_HOST)}/capture/`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(3000),
      }),
    );
    if (!ok) return yield* failure("unavailable", `PostHog answered ${status}`);
  }).pipe(
    Effect.ignore({ log: "Warn", message: "An event did not reach PostHog" }),
    Effect.annotateLogs({ event }),
  );
};
