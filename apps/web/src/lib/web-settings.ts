import { makeAppClient, type WebSettings } from "@tx-agent-kit/application/api";
import { Effect } from "effect";

let answer = (_settings: WebSettings): void => {};

/** Where the app runs and what to measure there, as soon as `loadWebSettings` has the answer. */
export const webSettings = new Promise<WebSettings>((resolve) => {
  answer = resolve;
});

/**
 * Asks the API, because the same build serves staging and prod. Without an answer the app works all
 * the same, and sends nothing to PostHog and Sentry.
 */
export const loadWebSettings = (): Promise<void> =>
  Effect.runPromise(
    makeAppClient(window.location.origin).pipe(
      Effect.flatMap((client) => client.webSettings.getWebSettings()),
      Effect.map((settings) => answer(settings)),
      Effect.ignore({ log: "Warn", message: "No settings, so PostHog and Sentry get nothing" }),
    ),
  );
