// An error in the log is an alert in Sentry. A warning is not.
//
// Sentry has one SDK for Node and another for Workers, so this talks to its Envelope API itself.
import { Cause, Effect, Logger, LogLevel, Option, References } from "effect";
import { safeLogger } from "./logger";
import { errorText } from "./safe-errors";
import { onceAMinute, reportTelemetryExport } from "./telemetry-diagnostics";
import { isLocalhostUrl } from "./url";

export interface SentryConfig {
  readonly SENTRY_DSN?: string;
  /** "true" shows the alerts in Spotlight, on a developer's machine. */
  readonly SENTRY_SPOTLIGHT?: string;
  readonly ENVIRONMENT?: string;
  readonly RELEASE_COMMIT?: string;
  readonly OTEL_SERVICE_NAME?: string;
}

interface Destination {
  readonly url: string;
  readonly key?: string;
}

/** Where a project takes its alerts. Its address (DSN) is `https://<key>@<host>/<project>`. */
const projectOf = (dsn: string): Destination | undefined => {
  const url = URL.parse(dsn);
  const project = /^(.*)\/(\d+)$/.exec(url?.pathname ?? "");
  if (!url?.username || !project) return undefined;
  if (url.protocol !== "https:" && !isLocalhostUrl(url)) return undefined;
  return { url: `${url.origin}${project[1]}/api/${project[2]}/envelope/`, key: url.username };
};

const destinationsOf = (config: SentryConfig): readonly Destination[] => {
  const dsn = config.SENTRY_DSN?.trim() ?? "";
  const project = projectOf(dsn);
  if (dsn && !project) reportTelemetryExport("alerts", "SENTRY_DSN is not the DSN of a project");
  return [
    ...(project ? [project] : []),
    ...(config.SENTRY_SPOTLIGHT === "true" ? [{ url: "http://127.0.0.1:8969/stream" }] : []),
  ];
};

const send = async ({ url, key }: Destination, body: string): Promise<void> => {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/x-sentry-envelope",
        ...(key ? { "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${key}` } : {}),
      },
      body,
      signal: AbortSignal.timeout(2000),
    });
    await response.body?.cancel();
    if (!response.ok) reportTelemetryExport("alerts", `HTTP ${response.status}`);
  } catch (error) {
    reportTelemetryExport("alerts", errorText(error));
  }
};

const rootCause = (error: Error): Error =>
  error.cause instanceof Error ? rootCause(error.cause) : error;

const isDue = onceAMinute();

/**
 * Sends the errors of a log to Sentry, and waits for the last ones when its scope closes. The same
 * failure is sent once a minute, because an outage fails every request. The log has them all.
 */
export const sentryLogger = (config: SentryConfig) =>
  Effect.gen(function* () {
    const destinations = destinationsOf(config);
    const sending = new Set<Promise<void>>();
    yield* Effect.addFinalizer(() => Effect.promise(() => Promise.all(sending)));

    return safeLogger(
      Logger.make(({ cause, date, fiber, logLevel, message }) => {
        if (destinations.length === 0 || LogLevel.isLessThan(logLevel, "Error")) return;
        const error = Option.getOrUndefined(Cause.findErrorOption(cause));
        const failed = error instanceof Error ? rootCause(error) : undefined;
        if (!isDue([config.SENTRY_DSN, message, failed?.name, failed?.message].join("\n"))) return;

        const id = crypto.randomUUID().replaceAll("-", "");
        const { span } = fiber.cache;
        const tags = Object.entries(fiber.getRef(References.CurrentLogAnnotations));
        const event = {
          event_id: id,
          timestamp: date.getTime() / 1000,
          platform: "javascript",
          level: logLevel.toLowerCase(),
          environment: config.ENVIRONMENT ?? "local",
          release: config.RELEASE_COMMIT,
          server_name: config.OTEL_SERVICE_NAME,
          // Sentry puts the first line of an issue together from the exception, and the second from
          // the transaction: what went wrong, and what failed because of it.
          exception: failed && { values: [{ type: failed.name, value: failed.message }] },
          transaction: message,
          message,
          fingerprint: ["{{ default }}", message],
          tags: Object.fromEntries(tags.map(([name, value]) => [name, String(value)])),
          extra: failed && { error: Cause.pretty(cause) },
          contexts: { trace: span && { trace_id: span.traceId, span_id: span.spanId } },
        };
        const envelope = [{ event_id: id, sent_at: date.toISOString() }, { type: "event" }, event]
          .map((part) => JSON.stringify(part))
          .join("\n");
        for (const destination of destinations) {
          const sent = send(destination, envelope).finally(() => sending.delete(sent));
          sending.add(sent);
        }
      }),
    );
  });
