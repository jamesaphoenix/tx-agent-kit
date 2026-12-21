// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_POSTHOG_HOST,
  _resetProductAnalyticsForTest,
  _setProductAnalyticsTestOverrides,
  captureProductEvent,
  captureProductPageview,
  getSessionReplayUrl,
  initializeProductAnalytics,
  isProductAnalyticsConfigured,
  isSessionReplayAllowedPath,
  syncProductAnalyticsIdentity,
} from "./product-analytics";

interface InitCall {
  readonly key: string;
  readonly options: {
    readonly api_host?: string;
    readonly capture_pageview?: boolean;
    readonly disable_session_recording?: boolean;
    readonly person_profiles?: string;
    readonly session_recording?: { readonly maskAllInputs?: boolean };
  };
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
  });

  it("is a no-op when VITE_POSTHOG_KEY is unset", async () => {
    const fake = createFakePostHog();
    _setProductAnalyticsTestOverrides({
      env: { environment: "test" },
      loader: async () => fake.mock as never,
    });

    expect(isProductAnalyticsConfigured()).toBe(false);
    captureProductPageview("/pricing", "");
    captureProductEvent("anything");
    syncProductAnalyticsIdentity({ userId: "u-1", email: "a@example.test" });
    await flush();

    expect(fake.mock.init).not.toHaveBeenCalled();
    expect(fake.mock.capture).not.toHaveBeenCalled();
    expect(getSessionReplayUrl()).toBeNull();
  });

  it.each([
    "/",
    "/blog",
    "/blog/a-small-start",
    "/feedback",
    "/roadmap",
    "/changelog",
    "/terms",
    "/privacy",
    "/unsubscribe",
    "/unsubscribe/tok-123",
  ])("disables session recording at init on public website page %s when logged out", async (pathname) => {
    const fake = createFakePostHog();
    window.history.replaceState({}, "", pathname);
    _setProductAnalyticsTestOverrides({
      env: { key: "phc_test", environment: "test" },
      loader: async () => fake.mock as never,
    });

    expect(isSessionReplayAllowedPath(pathname)).toBe(false);
    await initializeProductAnalytics();

    expect(fake.initCalls).toHaveLength(1);
    expect(fake.initCalls[0]?.options.api_host).toBe(DEFAULT_POSTHOG_HOST);
    expect(fake.initCalls[0]?.options.capture_pageview).toBe(false);
    expect(fake.initCalls[0]?.options.disable_session_recording).toBe(true);
    expect(fake.initCalls[0]?.options.session_recording?.maskAllInputs).toBe(true);
  });

  it.each([
    "/pricing",
    "/sign-up",
    "/sign-in",
    "/forgot-password",
    "/reset-password",
    "/invite/inv-1",
    "/authorize",
    "/device",
    "/onboarding",
    "/dashboard",
    "/billing",
    "/settings/profile",
    "/admin/feedback",
  ])("enables session recording at init on funnel or app page %s", async (pathname) => {
    const fake = createFakePostHog();
    window.history.replaceState({}, "", pathname);
    _setProductAnalyticsTestOverrides({
      env: { key: "phc_test", environment: "test" },
      loader: async () => fake.mock as never,
    });

    expect(isSessionReplayAllowedPath(pathname)).toBe(true);
    await initializeProductAnalytics();

    expect(fake.initCalls).toHaveLength(1);
    expect(fake.initCalls[0]?.options.disable_session_recording).toBe(false);
  });

  it("starts recording when navigating from public website traffic into a funnel page, and stops on return", async () => {
    const fake = createFakePostHog();
    window.history.replaceState({}, "", "/blog/a-small-start");
    _setProductAnalyticsTestOverrides({
      env: { key: "phc_test", environment: "test" },
      loader: async () => fake.mock as never,
    });

    captureProductPageview("/blog/a-small-start", "");
    await flush();
    expect(fake.initCalls[0]?.options.disable_session_recording).toBe(true);
    expect(fake.mock.startSessionRecording).not.toHaveBeenCalled();
    expect(getSessionReplayUrl()).toBeNull();

    window.history.replaceState({}, "", "/pricing");
    captureProductPageview("/pricing", "");
    await flush();
    expect(fake.mock.startSessionRecording).toHaveBeenCalledTimes(1);
    expect(getSessionReplayUrl()).toBe(
      "https://eu.posthog.com/project/1/replay/sess-1",
    );

    window.history.replaceState({}, "", "/changelog");
    captureProductPageview("/changelog", "");
    await flush();
    expect(fake.mock.stopSessionRecording).toHaveBeenCalledTimes(1);
    expect(getSessionReplayUrl()).toBeNull();

    window.history.replaceState({}, "", "/sign-up");
    captureProductPageview("/sign-up", "");
    await flush();
    expect(fake.mock.startSessionRecording).toHaveBeenCalledTimes(2);
  });

  it("enables recording on public pages once a user signs in, and stops on sign-out", async () => {
    const fake = createFakePostHog();
    window.history.replaceState({}, "", "/");
    _setProductAnalyticsTestOverrides({
      env: { key: "phc_test", environment: "test" },
      loader: async () => fake.mock as never,
    });

    captureProductPageview("/", "");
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
