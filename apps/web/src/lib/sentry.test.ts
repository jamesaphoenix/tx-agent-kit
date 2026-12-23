// @vitest-environment happy-dom
import type { BrowserOptions } from "@sentry/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetWebSentryForTest,
  _setWebSentryTestOverrides,
  captureWebException,
  initializeWebSentry,
  isWebSentryConfigured,
  syncWebSentryUser,
} from "./sentry";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("web Sentry integration", () => {
  beforeEach(() => {
    _resetWebSentryForTest();
  });

  afterEach(() => {
    _resetWebSentryForTest();
    vi.unstubAllGlobals();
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

  it("reports a handled error with its tags, and knows people by their ID only", async () => {
    const init = vi.fn<(options: BrowserOptions) => void>();
    const setUser = vi.fn();
    const captureException = vi.fn(() => "evt-1");
    _setWebSentryTestOverrides({
      env: {
        dsn: "https://pub@o1.ingest.de.sentry.io/123",
        environment: "staging",
        spotlight: false,
      },
      loader: async () => ({ init, setTag: vi.fn(), setUser, captureException }),
    });

    syncWebSentryUser("user-42");
    expect(await initializeWebSentry()).toBe(true);
    expect(init).toHaveBeenCalledTimes(1);
    expect(init.mock.calls[0]?.[0].dsn).toBe("https://pub@o1.ingest.de.sentry.io/123");
    expect(setUser).toHaveBeenCalledWith({ id: "user-42" });

    const boom = new Error("render failed");
    captureWebException(boom, { surface: "dashboard" });
    await flush();
    expect(captureException).toHaveBeenCalledWith(boom, {
      tags: { surface: "dashboard" },
    });

    syncWebSentryUser(null);
    expect(setUser).toHaveBeenLastCalledWith(null);
  });

  it("keeps a reset token away from Sentry, whatever its SDK collects by itself", async () => {
    window.history.replaceState({}, "", "/reset-password?token=secret-1#secret-1");
    vi.stubGlobal("fetch", async () => new Response("{}"));
    const Sentry = await import("@sentry/browser");
    const sent: string[] = [];
    _setWebSentryTestOverrides({
      env: {
        dsn: "https://pub@o1.ingest.de.sentry.io/123",
        environment: "staging",
        spotlight: false,
      },
      loader: async () => ({
        ...Sentry,
        init: (options) =>
          Sentry.init({
            ...options,
            transport: (transport) =>
              Sentry.createTransport(transport, async ({ body }) => {
                sent.push(typeof body === "string" ? body : new TextDecoder().decode(body));
                return { statusCode: 200 };
              }),
          }),
      }),
    });

    await initializeWebSentry();
    await fetch("/api/feedback?token=secret-1");
    window.history.pushState({}, "", "/sign-in?returnTo=secret-1");
    window.history.pushState({}, "", "/reset-password?token=secret-1");
    captureWebException(new Error("render failed"));
    // An error without a stack: Sentry names the page as its file.
    window.dispatchEvent(new ErrorEvent("error", { message: "Script error." }));
    await flush();
    await Sentry.flush();

    const report = sent.join("\n");
    expect(report).toContain("render failed");
    expect(report).toContain("Script error.");
    expect(report).toContain('"to":"/sign-in"');
    expect(report).toContain('"url":"/api/feedback"');
    expect(report).not.toContain("secret-1");
  });
});
