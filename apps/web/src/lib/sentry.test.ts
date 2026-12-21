// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetWebSentryForTest,
  _setWebSentryTestOverrides,
  captureWebException,
  initializeWebSentry,
  isWebSentryConfigured,
  syncWebSentryUser,
} from "./sentry";

interface SentryInitOptions {
  readonly dsn?: string;
  readonly environment: string;
  readonly sendDefaultPii: boolean;
  readonly tracesSampleRate: number;
  readonly spotlight?: boolean;
  readonly beforeSend?: <T extends { readonly request?: { url?: string } }>(
    event: T,
  ) => T;
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("web Sentry integration", () => {
  beforeEach(() => {
    _resetWebSentryForTest();
  });

  afterEach(() => {
    _resetWebSentryForTest();
  });

  it("stays inactive when neither VITE_SENTRY_DSN nor VITE_SENTRY_SPOTLIGHT is set", async () => {
    const init = vi.fn();
    _setWebSentryTestOverrides({
      env: { environment: "test", spotlight: false },
      loader: async () => ({
        init,
        setTag: vi.fn(),
        setUser: vi.fn(),
        captureException: vi.fn(() => "evt-1"),
      }),
    });

    expect(isWebSentryConfigured()).toBe(false);
    expect(await initializeWebSentry()).toBe(false);
    captureWebException(new Error("ignored"));
    await flush();
    expect(init).not.toHaveBeenCalled();
  });

  it("initializes with PII disabled, strips query strings in beforeSend, and tracks user IDs", async () => {
    let capturedOptions: SentryInitOptions | undefined;
    const init = vi.fn((options: SentryInitOptions) => {
      capturedOptions = options;
    });
    const setTag = vi.fn();
    const setUser = vi.fn();
    const captureException = vi.fn(() => "evt-1");

    _setWebSentryTestOverrides({
      env: {
        dsn: "https://pub@o1.ingest.de.sentry.io/123",
        environment: "staging",
        spotlight: false,
      },
      loader: async () => ({
        init,
        setTag,
        setUser,
        captureException,
      }),
    });

    syncWebSentryUser("user-42");
    expect(await initializeWebSentry()).toBe(true);
    expect(init).toHaveBeenCalledTimes(1);
    expect(capturedOptions?.dsn).toBe("https://pub@o1.ingest.de.sentry.io/123");
    expect(capturedOptions?.sendDefaultPii).toBe(false);
    expect(setUser).toHaveBeenCalledWith({ id: "user-42" });

    const sanitized = capturedOptions?.beforeSend?.({
      request: {
        url: "https://app.example.test/reset-password?token=secret-123#frag",
      },
    });
    expect(sanitized?.request?.url).toBe(
      "https://app.example.test/reset-password",
    );

    const boom = new Error("render failed");
    captureWebException(boom, { surface: "dashboard" });
    await flush();
    expect(captureException).toHaveBeenCalledWith(boom, {
      tags: { surface: "dashboard" },
    });

    syncWebSentryUser(null);
    expect(setUser).toHaveBeenLastCalledWith(null);
  });
});
