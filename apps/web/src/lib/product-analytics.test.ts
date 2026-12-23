// @vitest-environment happy-dom
import type { PostHogConfig } from "posthog-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_POSTHOG_HOST,
  _resetProductAnalyticsForTest,
  _setProductAnalyticsTestOverrides,
  captureProductEvent,
  captureProductPageview,
  getSessionReplayUrl,
  isProductAnalyticsConfigured,
  syncProductAnalyticsIdentity,
} from "./product-analytics";
import { AppRoute } from "./routes";

interface InitCall {
  readonly key: string;
  readonly options: Partial<PostHogConfig>;
}

function createFakePostHog() {
  const initCalls: InitCall[] = [];
  let recordingStarted = false;
  let replayUrl = "https://eu.posthog.com/project/1/replay/sess-1";

  const mock = {
    init: vi.fn((key: string, options: InitCall["options"]) => {
      initCalls.push({ key, options });
    }),
    capture: vi.fn(),
    identify: vi.fn(),
    group: vi.fn(),
    resetGroups: vi.fn(),
    reset: vi.fn(),
    register: vi.fn(),
    has_opted_out_capturing: vi.fn(() => false),
    get_session_id: vi.fn(() => "sess-1"),
    get_session_replay_url: vi.fn(() => replayUrl),
    startSessionRecording: vi.fn(() => {
      recordingStarted = true;
    }),
    stopSessionRecording: vi.fn(() => {
      recordingStarted = false;
    }),
    sessionRecordingStarted: vi.fn(() => recordingStarted),
  };

  return {
    mock,
    initCalls,
    setRecordingStarted: (value: boolean) => {
      recordingStarted = value;
    },
    setReplayUrl: (value: string) => {
      replayUrl = value;
    },
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("web product analytics (PostHog + SDK-level replay gating)", () => {
  beforeEach(() => {
    _resetProductAnalyticsForTest();
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    _resetProductAnalyticsForTest();
    vi.unstubAllGlobals();
  });

  it("is a no-op when VITE_POSTHOG_KEY is unset", async () => {
    const fake = createFakePostHog();
    _setProductAnalyticsTestOverrides({
      env: { environment: "test" },
      loader: async () => fake.mock,
    });

    expect(isProductAnalyticsConfigured()).toBe(false);
    captureProductPageview(AppRoute.Pricing());
    captureProductEvent("anything");
    syncProductAnalyticsIdentity({ userId: "u-1", email: "a@example.test" });
    await flush();

    expect(fake.mock.init).not.toHaveBeenCalled();
    expect(fake.mock.capture).not.toHaveBeenCalled();
    expect(getSessionReplayUrl()).toBeNull();
  });

  it.each([
    AppRoute.Home(),
    AppRoute.Blog(),
    AppRoute.BlogArticle(),
    AppRoute.PublicFeedback(),
    AppRoute.Roadmap(),
    AppRoute.Changelog(),
    AppRoute.Terms(),
    AppRoute.Privacy(),
    AppRoute.Unsubscribe(),
    AppRoute.EmailFeedback(),
    AppRoute.NotFound({ params: { "*": "missing" } }),
  ])("does not record a visitor on the public page $_tag", async (route) => {
    const fake = createFakePostHog();
    _setProductAnalyticsTestOverrides({
      env: { key: "phc_test", environment: "test" },
      loader: async () => fake.mock,
    });

    captureProductPageview(route);
    await flush();

    expect(fake.initCalls).toHaveLength(1);
    expect(fake.initCalls[0]?.options.api_host).toBe(DEFAULT_POSTHOG_HOST);
    expect(fake.initCalls[0]?.options.capture_pageview).toBe(false);
    expect(fake.initCalls[0]?.options.disable_session_recording).toBe(true);
    expect(fake.initCalls[0]?.options.session_recording?.maskAllInputs).toBe(true);
    expect(fake.mock.startSessionRecording).not.toHaveBeenCalled();
  });

  it.each([
    AppRoute.Pricing(),
    AppRoute.SignUp(),
    AppRoute.SignIn(),
    AppRoute.ForgotPassword(),
    AppRoute.ResetPassword(),
    AppRoute.Invite({ params: { id: "inv-1" } }),
    AppRoute.OAuthConsent(),
    AppRoute.Device(),
    AppRoute.Onboarding(),
    AppRoute.Dashboard(),
    AppRoute.Billing(),
    AppRoute.SettingsProfile(),
    AppRoute.AdminFeedback(),
  ])("records the funnel or app page $_tag from the start", async (route) => {
    const fake = createFakePostHog();
    _setProductAnalyticsTestOverrides({
      env: { key: "phc_test", environment: "test" },
      loader: async () => fake.mock,
    });

    captureProductPageview(route);
    await flush();

    expect(fake.initCalls).toHaveLength(1);
    expect(fake.initCalls[0]?.options.disable_session_recording).toBe(false);
  });

  it("sends one pageview per page, without what the page keeps in its address", async () => {
    const fake = createFakePostHog();
    _setProductAnalyticsTestOverrides({
      env: { key: "phc_test", environment: "test" },
      loader: async () => fake.mock,
    });

    captureProductPageview(AppRoute.Credits());
    captureProductPageview(AppRoute.Credits({ search: { limit: 50 } }));
    captureProductPageview(AppRoute.ResetPassword({ search: { token: "secret" } }));
    await flush();

    const origin = window.location.origin;
    expect(fake.mock.capture.mock.calls).toEqual([
      ["$pageview", { $current_url: `${origin}/credits`, $pathname: "/credits" }],
      [
        "$pageview",
        { $current_url: `${origin}/reset-password`, $pathname: "/reset-password" },
      ],
    ]);
  });

  it("keeps a reset token away from PostHog, whatever its SDK sends by itself", async () => {
    window.history.replaceState({}, "", "/reset-password?token=secret-1");
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (address: string, request?: RequestInit) => {
      sent.push(decodeURIComponent(`${address} ${String(request?.body)}`));
      return Response.json({});
    });
    const { PostHog } = await import("posthog-js");
    const posthog = new PostHog();
    const init = posthog.init.bind(posthog);
    posthog.init = (key, config) =>
      init(key, {
        ...config,
        // Send every event at once, readable, and from a test browser too.
        request_batching: false,
        disable_compression: true,
        opt_out_useragent_filter: true,
      });
    _setProductAnalyticsTestOverrides({
      env: { key: "phc_test", environment: "test" },
      loader: async () => posthog,
    });

    captureProductPageview(AppRoute.ResetPassword({ search: { token: "secret-1" } }));
    captureProductEvent("password_reset_requested");
    syncProductAnalyticsIdentity({ userId: "user-1", email: "user@example.test" });

    await vi.waitFor(() => {
      expect(sent.join("\n")).toContain("password_reset_requested");
      expect(sent.join("\n")).toContain("$identify");
      expect(sent.join("\n")).toContain("/flags/");
    });
    expect(sent.filter((request) => request.includes("secret-1"))).toEqual([]);
  });

  it("starts recording when navigating from public website traffic into a funnel page, and stops on return", async () => {
    const fake = createFakePostHog();
    _setProductAnalyticsTestOverrides({
      env: { key: "phc_test", environment: "test" },
      loader: async () => fake.mock,
    });

    captureProductPageview(AppRoute.BlogArticle());
    await flush();
    expect(fake.initCalls[0]?.options.disable_session_recording).toBe(true);
    expect(fake.mock.startSessionRecording).not.toHaveBeenCalled();
    expect(getSessionReplayUrl()).toBeNull();

    captureProductPageview(AppRoute.Pricing());
    await flush();
    expect(fake.mock.startSessionRecording).toHaveBeenCalledTimes(1);
    expect(getSessionReplayUrl()).toBe(
      "https://eu.posthog.com/project/1/replay/sess-1",
    );

    captureProductPageview(AppRoute.Changelog());
    await flush();
    expect(fake.mock.stopSessionRecording).toHaveBeenCalledTimes(1);
    expect(getSessionReplayUrl()).toBeNull();

    captureProductPageview(AppRoute.SignUp());
    await flush();
    expect(fake.mock.startSessionRecording).toHaveBeenCalledTimes(2);
  });

  it("enables recording on public pages once a user signs in, and stops on sign-out", async () => {
    const fake = createFakePostHog();
    _setProductAnalyticsTestOverrides({
      env: { key: "phc_test", environment: "test" },
      loader: async () => fake.mock,
    });

    captureProductPageview(AppRoute.Home());
    await flush();
    expect(fake.mock.startSessionRecording).not.toHaveBeenCalled();

    syncProductAnalyticsIdentity({
      userId: "user-1",
      email: "user@example.test",
      organizationId: "org-1",
    });
    await flush();
    expect(fake.mock.identify).toHaveBeenCalledWith("user-1", {
      email: "user@example.test",
    });
    expect(fake.mock.group).toHaveBeenCalledWith("organization", "org-1");
    expect(fake.mock.startSessionRecording).toHaveBeenCalledTimes(1);

    syncProductAnalyticsIdentity(null);
    await flush();
    expect(fake.mock.reset).toHaveBeenCalledTimes(1);
    expect(fake.mock.stopSessionRecording).toHaveBeenCalledTimes(1);
  });
});
