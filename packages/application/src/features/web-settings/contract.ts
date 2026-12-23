import { Schema } from "effect";
import { publicGroup, READ, rootContract } from "../../platform/contract";

/** What the web app needs to know about where it runs. Anybody can read this, so it holds no secret. */
export const WebSettings = Schema.Struct({
  environment: Schema.String,
  /** The deployed commit. */
  release: Schema.optional(Schema.String),
  /** Without this the web app sends nothing to PostHog. */
  posthog: Schema.optional(Schema.Struct({ key: Schema.String, host: Schema.String })),
  /** Without a DSN or Spotlight it sends nothing to Sentry. */
  sentryDsn: Schema.optional(Schema.String),
  spotlight: Schema.Boolean,
});
export type WebSettings = typeof WebSettings.Type;

export const getWebSettings = rootContract("GET", {
  id: "getWebSettings",
  group: "webSettings",
  command: "web-settings get",
  path: "/api/web-settings",
  access: "public",
  effects: READ,
  surfaces: { cli: "Only the web app needs it", mcp: "Only the web app needs it" },
  output: WebSettings,
});

export const webSettingsContracts = [getWebSettings] as const;
export const webSettingsGroup = publicGroup("webSettings", webSettingsContracts);
