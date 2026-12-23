// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Cause, Effect, Logger } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { afterEach, vi } from "vitest";
import { AppRoute } from "@/lib/routes";
import { _resetWebSentryForTest, _setWebSentryTestOverrides } from "@/lib/sentry";
import { makeWebTestEnv } from "@/testing";
import { App } from "./app";
import { crashLogger } from "./crashes";

afterEach(() => {
  _resetWebSentryForTest();
  vi.unstubAllGlobals();
});

/** An answer that throws where the API client does not expect it. */
const brokenAnswer = () =>
  Object.defineProperty(new Response("{}"), "headers", {
    get: () => {
      throw new Error("made-up crash");
    },
  });

it.effect("says that a part of the page crashed until another page opens, and reports it", () => {
  const reportError = vi.fn();
  vi.stubGlobal("reportError", reportError);
  _setWebSentryTestOverrides({ settings: { environment: "test", spotlight: false } });
  const env = makeWebTestEnv({
    customResponder: ({ pathname }) =>
      pathname.endsWith("/email/preferences") ? brokenAnswer() : new Response(null, { status: 418 }),
  });
  const open = (name: string) => HtmlLocator.role("link", { name });
  const notice = Locator.text("Something went wrong on this page");
  return env.provide(
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      yield* play.expect(notice).toBeAbsent();
      // The test host stops at a crash until the test says that it expected one.
      const { message } = yield* Effect.flip(play.click(open("Email")));
      expect(message).toContain("/EmailPage[] failed in subscription: Error: made-up crash");
      yield* TestHost.expectFailure(message.split(" ")[0] ?? "");
      yield* play.expect(notice).toExist();
      expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ message: "made-up crash" }));

      yield* play.click(open("Dashboard"));
      yield* play.expect(notice).toBeAbsent();
    }).pipe(Effect.provideService(Logger.CurrentLoggers, new Set([crashLogger]))),
  );
});

it.effect("takes only an error in the log for a crash", () =>
  Effect.gen(function* () {
    const reportError = vi.fn<(error: Error) => void>();
    vi.stubGlobal("reportError", reportError);
    _setWebSentryTestOverrides({ settings: { environment: "test", spotlight: false } });

    yield* Effect.logWarning("Not copied", Cause.fail(new Error("no clipboard")));
    yield* Effect.logError("A page failed", Cause.die(new Error("made-up crash")));
    yield* Effect.promise(() => vi.waitFor(() => expect(reportError).toHaveBeenCalled()));

    expect(reportError.mock.calls.map(([error]) => error.message)).toEqual(["made-up crash"]);
  }).pipe(Effect.provideService(Logger.CurrentLoggers, new Set([crashLogger]))),
);
