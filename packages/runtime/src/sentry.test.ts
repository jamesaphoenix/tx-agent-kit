import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SPOTLIGHT_URL,
  captureServerException,
  parseSentryDsn,
  type SentryFetch,
} from "./sentry";

describe("server Sentry envelope reporting", () => {
  it("parses valid HTTPS and localhost DSNs and rejects malformed or insecure ones", () => {
    expect(parseSentryDsn("https://abc123@o1.ingest.de.sentry.io/450123")).toEqual({
      publicKey: "abc123",
      envelopeUrl: "https://o1.ingest.de.sentry.io/api/450123/envelope/",
    });
    expect(parseSentryDsn("http://127.0.0.1:9000/42")).toBeNull();
    expect(parseSentryDsn("http://pub@127.0.0.1:9000/42")).toEqual({
      publicKey: "pub",
      envelopeUrl: "http://127.0.0.1:9000/api/42/envelope/",
    });
    expect(parseSentryDsn("http://pub@sentry.example.com/42")).toBeNull();
    expect(parseSentryDsn("https://pub@sentry.example.com/not-numeric")).toBeNull();
    expect(parseSentryDsn(undefined)).toBeNull();
  });

  it("is a no-op when neither SENTRY_DSN nor SENTRY_SPOTLIGHT is enabled", async () => {
    let called = false;
    const transport: SentryFetch = async () => {
      called = true;
      return { ok: true };
    };
    const eventId = await captureServerException(
      {},
      { errorType: "UnavailableError", message: "boom" },
      transport,
    );
    expect(eventId).toBeNull();
    expect(called).toBe(false);
  });

  it("redacts secrets, attaches W3C trace context, and posts an envelope to Sentry", async () => {
    const requests: Array<{
      url: string;
      headers: Readonly<Record<string, string>>;
      body: string;
    }> = [];
    const transport: SentryFetch = async (url, init) => {
      requests.push({ url, headers: init.headers, body: init.body });
      return { ok: true };
    };

    const eventId = await captureServerException(
      {
        SENTRY_DSN: "https://pub123@o9.ingest.de.sentry.io/777",
        ENVIRONMENT: "staging",
        RELEASE_COMMIT: "abc1234",
        OTEL_SERVICE_NAME: "tx-agent-kit-api",
      },
      {
        errorType: "UnavailableError",
        message: "Failed with authorization: Bearer secret-token-12345",
        route: "/api/organizations",
        method: "POST",
        statusCode: 503,
        trace: {
          traceparent:
            "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
        },
      },
      transport,
    );

    expect(eventId).toMatch(/^[0-9a-f]{32}$/);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      "https://o9.ingest.de.sentry.io/api/777/envelope/",
    );
    expect(requests[0]?.headers["x-sentry-auth"]).toContain("sentry_key=pub123");
    const lines = (requests[0]?.body ?? "").split("\n");
    expect(lines).toHaveLength(3);
    const payload = Schema.decodeSync(
      Schema.fromJsonString(
        Schema.Struct({
          event_id: Schema.String,
          environment: Schema.String,
          release: Schema.String,
          tags: Schema.Record(Schema.String, Schema.String),
          exception: Schema.Struct({
            values: Schema.Array(
              Schema.Struct({ type: Schema.String, value: Schema.String }),
            ),
          }),
          contexts: Schema.Struct({
            trace: Schema.Struct({
              trace_id: Schema.String,
              span_id: Schema.String,
            }),
          }),
        }),
      ),
    )(lines[2] ?? "");
    expect(payload.event_id).toBe(eventId);
    expect(payload.environment).toBe("staging");
    expect(payload.release).toBe("abc1234");
    expect(payload.tags["http.route"]).toBe("/api/organizations");
    expect(payload.tags["http.status_code"]).toBe("503");
    expect(payload.exception.values[0]?.value).not.toContain("secret-token-12345");
    expect(payload.contexts.trace).toEqual({
      trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
      span_id: "00f067aa0ba902b7",
    });
  });

  it("delivers to local Spotlight when SENTRY_SPOTLIGHT=true without a DSN", async () => {
    const urls: string[] = [];
    const transport: SentryFetch = async (url) => {
      urls.push(url);
      return { ok: true };
    };

    const eventId = await captureServerException(
      { SENTRY_SPOTLIGHT: "true", ENVIRONMENT: "local" },
      { errorType: "Error", message: "local failure" },
      transport,
    );
    expect(eventId).toMatch(/^[0-9a-f]{32}$/);
    expect(urls).toEqual([DEFAULT_SPOTLIGHT_URL]);
  });
});
