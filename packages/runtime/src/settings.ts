import { Schema } from "effect";
import type { DatabaseUrls } from "./providers/postgres/driver";

/** Environment variables, as `process.env` holds them. */
export type Variables = Readonly<Record<string, string | undefined>>;

const optional = Schema.optionalKey(Schema.String);

/** Every setting the API and the worker read. A setting that is not listed here never reaches them. */
export const SettingsSchema = Schema.Struct({
  ENVIRONMENT: Schema.Literals(["local", "staging", "prod"]),
  /** The address people open. Links in emails and sign-in redirects start with it. */
  APP_URL: Schema.String.check(Schema.isPattern(/^https?:\/\/[^/]/)),
  AUTH_SECRET: Schema.String,
  /** The shard that new organizations are placed on. */
  DEFAULT_SHARD: Schema.String,

  /** The folder with the built web app. */
  ASSETS_DIR: optional,
  /** How many proxies every request comes through. Each one says who called it. */
  TRUST_PROXY: Schema.optionalKey(
    Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  ),
  RELEASE_COMMIT: optional,
  WORKTREE_ID: optional,
  /** The optional modules to switch on, separated by commas. */
  ENABLED_MODULES: optional,
  /** Who may use the admin pages, separated by commas. */
  SYSTEM_ADMIN_EMAILS: optional,
  /** Lifecycle emails are on unless this is "off". */
  LIFECYCLE_EMAILS: optional,
  /** "true" lets a local process call Stripe and Resend. */
  LOCAL_EXTERNAL_EFFECTS: optional,
  TEMPORAL_ENABLED: optional,

  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,

  STRIPE_PUBLISHABLE_KEY: optional,
  STRIPE_SECRET_KEY: optional,
  STRIPE_WEBHOOK_SECRET: optional,
  STRIPE_PRICE_ID: optional,
  STRIPE_TOPUP_PRICE_ID: optional,
  STRIPE_TOPUP_CREDITS: optional,

  RESEND_API_KEY: optional,
  EMAIL_FROM: optional,

  FEEDBACK_API_TOKEN: optional,
  FEEDBACK_APP_ID: optional,

  POSTHOG_API_KEY: optional,
  POSTHOG_HOST: optional,
  SENTRY_DSN: optional,
  /** Where the web app reports to. Everybody can read it. */
  WEB_SENTRY_DSN: optional,
  SENTRY_SPOTLIGHT: optional,

  OTEL_EXPORTER_OTLP_ENDPOINT: optional,
  OTEL_ACCESS_CLIENT_ID: optional,
  OTEL_ACCESS_CLIENT_SECRET: optional,
  OTEL_ALLOW_INSECURE_INTERNAL: optional,
  OTEL_SERVICE_NAME: optional,
});

export type Settings = typeof SettingsSchema.Type;

const databaseAddress = Schema.String.check(
  Schema.makeFilter((address) =>
    /[?&]schema=/.test(address)
      ? "The driver ignores a schema parameter, so two environments in one database would share their tables. Give each environment databases of its own."
      : undefined,
  ),
);

/** What decides which tables an address leads to: the options can choose a schema. */
const placeOf = (address: string) => {
  const url = URL.parse(address);
  return url
    ? [url.hostname, url.port || "5432", url.pathname, url.searchParams.get("options")].join(" ")
    : address;
};

export const DatabaseVariables = Schema.Struct({
  POSTGRES_CONTROL_DB_URL: databaseAddress,
  POSTGRES_SHARD_0_URL: databaseAddress,
  POSTGRES_SHARD_1_URL: databaseAddress,
}).check(
  Schema.makeFilter(({ POSTGRES_CONTROL_DB_URL, ...shards }) =>
    Object.entries(shards)
      .filter(([, address]) => placeOf(address) === placeOf(POSTGRES_CONTROL_DB_URL))
      .map(([name]) => ({
        path: [name],
        issue: "This is the control database. The shards need another one.",
      })),
  ),
);

const temporalServer = {
  TEMPORAL_ADDRESS: Schema.String,
  TEMPORAL_NAMESPACE: Schema.String,
  /** Starts the name of every queue and workflow, so environments can share a namespace. */
  TEMPORAL_QUEUE_PREFIX: optional,
  TEMPORAL_TLS: Schema.Literals(["true", "false"]),
  /** The PEM root certificate of a server that has a private one. */
  TEMPORAL_SERVER_CA: optional,
};
/** What the worker reads as well once TEMPORAL_ENABLED is "true". */
export const TemporalVariables = Schema.Union([
  Schema.Struct({ ...temporalServer, TEMPORAL_AUTH: Schema.Literal("none") }),
  Schema.Struct({
    ...temporalServer,
    TEMPORAL_AUTH: Schema.Literal("api-key"),
    TEMPORAL_API_KEY: Schema.String,
  }),
  Schema.Struct({
    ...temporalServer,
    TEMPORAL_AUTH: Schema.Literal("mtls"),
    TEMPORAL_CLIENT_CERT: Schema.String,
    TEMPORAL_CLIENT_KEY: Schema.String,
  }),
]);
export type TemporalSettings = typeof TemporalVariables.Type;

const decodeSettings = Schema.decodeUnknownSync(SettingsSchema, { errors: "all" });
const decodeDatabases = Schema.decodeUnknownSync(DatabaseVariables, { errors: "all" });
const decodeTemporal = Schema.decodeUnknownSync(TemporalVariables, { errors: "all" });

/** What a process on a developer's machine uses when nothing else is set. */
export const localSettings = {
  ENVIRONMENT: "local",
  APP_URL: "http://127.0.0.1:4000",
  AUTH_SECRET: "local-dev-secret-change-in-production-32chars",
  DEFAULT_SHARD: "shard-0",
} satisfies Settings;

/** Leaves out empty variables: an env template writes those for "not set". */
export const filledIn = (variables: Variables) =>
  Object.fromEntries(
    Object.entries(variables)
      .map(([name, value]) => [name, value?.trim()] as const)
      .filter(([, value]) => value),
  );

/**
 * Reads the settings of this process. A local one starts with nothing set, and gets the keys that
 * charge cards and send emails only when LOCAL_EXTERNAL_EFFECTS is "true". Staging and prod have to
 * name their address and a secret of their own, so a forgotten setting stops the start.
 */
export const readSettings = (variables: Variables = process.env): Settings => {
  const given = filledIn(variables);
  const isLocal = (given.ENVIRONMENT ?? "local") === "local";
  if (isLocal && given.NODE_ENV === "production")
    throw new Error(
      'Set ENVIRONMENT to "staging" or "prod": this process runs with NODE_ENV=production.',
    );
  const settings = decodeSettings(isLocal ? { ...localSettings, ...given } : given);
  if (
    !isLocal &&
    (settings.AUTH_SECRET.length < 32 ||
      settings.AUTH_SECRET === localSettings.AUTH_SECRET)
  )
    throw new Error(
      `Set AUTH_SECRET to at least 32 random characters when ENVIRONMENT is "${settings.ENVIRONMENT}".`,
    );
  if (!isLocal || settings.LOCAL_EXTERNAL_EFFECTS === "true") return settings;
  const { STRIPE_SECRET_KEY: _payments, RESEND_API_KEY: _email, ...withoutKeys } = settings;
  return withoutKeys;
};

/** Reads the three database addresses. None has a default: a guess could be another plane's data. */
export const readDatabaseUrls = (
  variables: Variables = process.env,
): DatabaseUrls => {
  const urls = decodeDatabases(filledIn(variables));
  return {
    CONTROL_DB: urls.POSTGRES_CONTROL_DB_URL,
    SHARD_0: urls.POSTGRES_SHARD_0_URL,
    SHARD_1: urls.POSTGRES_SHARD_1_URL,
  };
};

/** Reads how to reach Temporal. Only a local process may leave out where it is. */
export const readTemporalSettings = (
  environment: Settings["ENVIRONMENT"],
  variables: Variables = process.env,
): TemporalSettings => {
  const isLocal = environment === "local";
  return decodeTemporal({
    TEMPORAL_TLS: isLocal ? "false" : "true",
    TEMPORAL_AUTH: "none",
    ...(isLocal
      ? { TEMPORAL_ADDRESS: "127.0.0.1:7233", TEMPORAL_NAMESPACE: "default" }
      : {}),
    ...filledIn(variables),
  });
};
