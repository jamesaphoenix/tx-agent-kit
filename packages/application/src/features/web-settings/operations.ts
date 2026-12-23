import { resolvePostHogHost, type EdgeEnv } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { implement } from "../../platform/operation";
import * as contract from "./contract";

export const webSettings = (
  env: Pick<
    EdgeEnv,
    | "ENVIRONMENT"
    | "RELEASE_COMMIT"
    | "POSTHOG_API_KEY"
    | "POSTHOG_HOST"
    | "WEB_SENTRY_DSN"
    | "SENTRY_SPOTLIGHT"
  >,
): contract.WebSettings => ({
  environment: env.ENVIRONMENT,
  release: env.RELEASE_COMMIT,
  posthog: env.POSTHOG_API_KEY
    ? { key: env.POSTHOG_API_KEY, host: resolvePostHogHost(env.POSTHOG_HOST) }
    : undefined,
  sentryDsn: env.WEB_SENTRY_DSN,
  spotlight: env.SENTRY_SPOTLIGHT === "true",
});

export const webSettingsOperations = {
  getWebSettings: implement(contract.getWebSettings, (c) => Effect.succeed(webSettings(c.env))),
};
