import { describe, expect, it, vi } from "vitest";
import { run } from "./index";
import {
  DEFAULT_POSTHOG_HOST,
  captureServerEvent,
  resolvePostHogHost,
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

  it("sends nothing without POSTHOG_API_KEY", async () => {
    const transport = vi.fn<typeof fetch>();
    await run(
      captureServerEvent({}, { event: "organization_created", distinctId: "user-1" }, transport),
    );
    expect(transport).not.toHaveBeenCalled();
  });

  it("posts structured capture payloads with groups and environment metadata", async () => {
    const transport = vi.fn<typeof fetch>(async () => new Response());
    await run(
      captureServerEvent(
        {
          POSTHOG_API_KEY: "phc_test_key",
          POSTHOG_HOST: "https://us.i.posthog.com",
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
      ),
    );

    const request = new Request(...transport.mock.calls[0]);
    expect(request.url).toBe("https://us.i.posthog.com/capture/");
    expect(await request.json()).toMatchObject({
      api_key: "phc_test_key",
      event: "checkout_completed",
      distinct_id: "user-42",
      properties: {
        environment: "staging",
        service: "tx-agent-kit-api",
        plan: "pro",
        amountMinor: 2900,
        $groups: { organization: "org-99" },
      },
    });
  });

  it.each([
    {
      given: "cannot be reached",
      answer: () => {
        throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
      },
      reason: /did not reach PostHog.*fetch failed.*connect ECONNREFUSED/,
    },
    {
      given: "refuses the event",
      answer: () => new Response("invalid API key", { status: 401 }),
      reason: /did not reach PostHog.*PostHog answered 401/,
    },
  ])("breaks nothing and says why when PostHog $given", async ({ answer, reason }) => {
    const print = vi.spyOn(console, "warn").mockReturnValue(undefined);
    await run(
      captureServerEvent(
        { POSTHOG_API_KEY: "phc_test_key" },
        { event: "user_signed_up", distinctId: "user-1" },
        async () => answer(),
      ),
    );
    expect(print.mock.calls).toEqual([[expect.stringMatching(reason)]]);
  });
});
