import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_POSTHOG_HOST,
  captureServerEvent,
  resolvePostHogHost,
  type AnalyticsFetch,
} from "./product-analytics";

describe("server product analytics (PostHog)", () => {
  it("defaults to EU PostHog host and rejects insecure non-local hosts", () => {
    expect(resolvePostHogHost()).toBe(DEFAULT_POSTHOG_HOST);
    expect(resolvePostHogHost("https://us.i.posthog.com/")).toBe(
      "https://us.i.posthog.com",
    );
    expect(resolvePostHogHost("http://127.0.0.1:8010/")).toBe(
      "http://127.0.0.1:8010",
    );
    expect(resolvePostHogHost("http://example.com")).toBe(DEFAULT_POSTHOG_HOST);
    expect(resolvePostHogHost("not a url")).toBe(DEFAULT_POSTHOG_HOST);
  });

  it("is a no-op without POSTHOG_API_KEY", async () => {
    let called = false;
    const transport: AnalyticsFetch = async () => {
      called = true;
      return { ok: true };
    };
    const ok = await captureServerEvent(
      {},
      { event: "organization_created", distinctId: "user-1" },
      transport,
    );
    expect(ok).toBe(false);
    expect(called).toBe(false);
  });

  it("posts structured capture payloads with groups and environment metadata", async () => {
    let capturedUrl = "";
    let capturedBody = "";
    const transport: AnalyticsFetch = async (url, init) => {
      capturedUrl = url;
      capturedBody = init.body;
      return { ok: true };
    };

    const ok = await captureServerEvent(
      {
        POSTHOG_API_KEY: "phc_test_key",
        POSTHOG_HOST: "https://eu.i.posthog.com",
        ENVIRONMENT: "staging",
        OTEL_SERVICE_NAME: "tx-agent-kit-api",
      },
      {
        event: "checkout_completed",
        distinctId: "user-42",
        properties: { plan: "pro", amountMinor: 2900 },
        groups: { organization: "org-99" },
      },
      transport,
    );

    expect(ok).toBe(true);
    expect(capturedUrl).toBe("https://eu.i.posthog.com/capture/");
    const parsed = Schema.decodeSync(
      Schema.fromJsonString(
        Schema.Struct({
          api_key: Schema.String,
          event: Schema.String,
          distinct_id: Schema.String,
          properties: Schema.JsonObject,
        }),
      ),
    )(capturedBody);
    expect(parsed.api_key).toBe("phc_test_key");
    expect(parsed.event).toBe("checkout_completed");
    expect(parsed.distinct_id).toBe("user-42");
    expect(parsed.properties.environment).toBe("staging");
    expect(parsed.properties.service).toBe("tx-agent-kit-api");
    expect(parsed.properties.plan).toBe("pro");
    expect(parsed.properties.$groups).toEqual({ organization: "org-99" });
  });

  it("swallows network errors so analytics never breaks application requests", async () => {
    const transport: AnalyticsFetch = async () => {
      throw new Error("network unreachable");
    };
    const ok = await captureServerEvent(
      { POSTHOG_API_KEY: "phc_test_key" },
      { event: "user_signed_up", distinctId: "user-1" },
      transport,
    );
    expect(ok).toBe(false);
  });
});
