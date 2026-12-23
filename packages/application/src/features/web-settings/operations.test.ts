import { expect, it } from "vitest";
import { webSettings } from "./operations";

it("tells the web app where it runs and what to measure", () => {
  expect(
    webSettings({
      ENVIRONMENT: "staging",
      RELEASE_COMMIT: "abc1234",
      POSTHOG_API_KEY: "phc_test",
      WEB_SENTRY_DSN: "https://public@sentry.example.test/2",
    }),
  ).toEqual({
    environment: "staging",
    release: "abc1234",
    posthog: { key: "phc_test", host: "https://eu.i.posthog.com" },
    sentryDsn: "https://public@sentry.example.test/2",
    spotlight: false,
  });
});

it("asks for nothing to be measured without keys", () => {
  expect(webSettings({ ENVIRONMENT: "local", POSTHOG_API_KEY: "", SENTRY_SPOTLIGHT: "true" })).toEqual({
    environment: "local",
    spotlight: true,
  });
});
