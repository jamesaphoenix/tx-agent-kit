// @vitest-environment happy-dom
import type { BrowserOptions } from "@sentry/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetWebSentryForTest,
  _setWebSentryTestOverrides,
  captureWebException,
  initializeWebSentry,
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

  it("sends nothing without a DSN or Spotlight", async () => {
    const init = vi.fn();
    _setWebSentryTestOverrides({
      settings: { environment: "test", spotlight: false },
      loader: async () => ({
        init,
        setTag: vi.fn(),
        setUser: vi.fn(),
        captureException: vi.fn(() => "evt-1"),
      }),
    });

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
      settings: {
        sentryDsn: "https://pub@o1.ingest.de.sentry.io/123",
        environment: "staging",
        release: "abc1234",
        spotlight: false,
      },
      loader: async () => ({ init, setTag: vi.fn(), setUser, captureException }),
    });

    syncWebSentryUser("user-42");
    expect(await initializeWebSentry()).toBe(true);
    expect(init).toHaveBeenCalledTimes(1);
    expect(init.mock.calls[0]?.[0]).toMatchObject({
      dsn: "https://pub@o1.ingest.de.sentry.io/123",
      environment: "staging",
      release: "abc1234",
    });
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
      settings: {
        sentryDsn: "https://pub@o1.ingest.de.sentry.io/123",
        environment: "staging",
        release: "abc1234",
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
