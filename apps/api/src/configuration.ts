import type { NodeAppEnvOverrides } from "@tx-agent-kit/runtime";

export function readProcessDatabaseUrls(
  envSource: Readonly<Record<string, string | undefined>> = process.env,
): {
  readonly CONTROL_DB: string;
  readonly SHARD_0: string;
  readonly SHARD_1: string;
} {
  const control =
    envSource.POSTGRES_CONTROL_DB_URL?.trim() ||
    envSource.CONTROL_DATABASE_URL?.trim();
  const shard0 =
    envSource.POSTGRES_SHARD_0_URL?.trim() ||
    envSource.SHARD_0_DATABASE_URL?.trim();
  const shard1 =
    envSource.POSTGRES_SHARD_1_URL?.trim() ||
    envSource.SHARD_1_DATABASE_URL?.trim();
  if (!control || !shard0 || !shard1) {
    throw new Error(
      "Database URLs are required. Set POSTGRES_CONTROL_DB_URL, POSTGRES_SHARD_0_URL, and POSTGRES_SHARD_1_URL (or legacy CONTROL_DATABASE_URL, SHARD_0_DATABASE_URL, SHARD_1_DATABASE_URL). Control and tenant planes require separate Postgres URLs.",
    );
  }
  return { CONTROL_DB: control, SHARD_0: shard0, SHARD_1: shard1 };
}

export function resolveApiListenConfig(
  envSource: Readonly<Record<string, string | undefined>> = process.env,
): { readonly port: number; readonly host: string } {
  const rawPort = envSource.PORT ?? envSource.API_PORT ?? "4000";
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid API port: ${rawPort}`);
  }
  const host = envSource.HOST ?? envSource.API_HOST ?? "0.0.0.0";
  return { port, host };
}

export function readProcessOverrides(
  port: number,
  host: string,
  envSource: Readonly<Record<string, string | undefined>> = process.env,
): NodeAppEnvOverrides {
  const rawEnvironment = envSource.ENVIRONMENT;
  if (
    rawEnvironment !== undefined &&
    rawEnvironment !== "" &&
    rawEnvironment !== "local" &&
    rawEnvironment !== "staging" &&
    rawEnvironment !== "prod"
  ) {
    throw new Error(
      `Unrecognized ENVIRONMENT "${rawEnvironment}". Expected "local", "staging", or "prod".`,
    );
  }
  if (
    envSource.NODE_ENV === "production" &&
    rawEnvironment !== "staging" &&
    rawEnvironment !== "prod"
  ) {
    throw new Error(
      'When NODE_ENV=production, ENVIRONMENT must be explicitly set to "staging" or "prod".',
    );
  }
  const environment: "local" | "staging" | "prod" =
    rawEnvironment === "staging" || rawEnvironment === "prod"
      ? rawEnvironment
      : "local";

  const rawAuthSecret = envSource.AUTH_SECRET;
  if (
    environment !== "local" &&
    (!rawAuthSecret || rawAuthSecret.length < 32)
  ) {
    throw new Error(
      `AUTH_SECRET of at least 32 characters is required when ENVIRONMENT="${environment}".`,
    );
  }

  return {
    PORT: port,
    HOST: host,
    ENVIRONMENT: environment,
    APP_URL: envSource.APP_URL ?? `http://127.0.0.1:${port}`,
    AUTH_SECRET:
      rawAuthSecret ??
      "local-dev-secret-change-in-production-32chars",
    DEFAULT_SHARD: envSource.DEFAULT_SHARD ?? "shard-0",
    ASSETS_DIR: envSource.ASSETS_DIR,
    RELEASE_COMMIT: envSource.RELEASE_COMMIT,
    WORKTREE_ID: envSource.WORKTREE_ID,
    ENABLED_MODULES: envSource.ENABLED_MODULES,
    POSTHOG_API_KEY: envSource.POSTHOG_API_KEY,
    POSTHOG_HOST: envSource.POSTHOG_HOST,
    SENTRY_DSN: envSource.SENTRY_DSN,
    SENTRY_SPOTLIGHT: envSource.SENTRY_SPOTLIGHT,
    SYSTEM_ADMIN_EMAILS: envSource.SYSTEM_ADMIN_EMAILS,
    LOCAL_EXTERNAL_EFFECTS: envSource.LOCAL_EXTERNAL_EFFECTS,
    TEMPORAL_ENABLED: envSource.TEMPORAL_ENABLED,
    NATIVE_TRANSPORT: envSource.NATIVE_TRANSPORT,
    NATIVE_DISPATCHER_URL: envSource.NATIVE_DISPATCHER_URL,
    NATIVE_BRIDGE_SECRET: envSource.NATIVE_BRIDGE_SECRET,
    STRIPE_PUBLISHABLE_KEY: envSource.STRIPE_PUBLISHABLE_KEY,
    STRIPE_SECRET_KEY: envSource.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: envSource.STRIPE_WEBHOOK_SECRET,
    STRIPE_PRICE_ID: envSource.STRIPE_PRICE_ID,
    STRIPE_TOPUP_PRICE_ID: envSource.STRIPE_TOPUP_PRICE_ID,
    STRIPE_TOPUP_CREDITS: envSource.STRIPE_TOPUP_CREDITS,
    RESEND_API_KEY: envSource.RESEND_API_KEY,
    EMAIL_FROM: envSource.EMAIL_FROM,
    GOOGLE_CLIENT_ID: envSource.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: envSource.GOOGLE_CLIENT_SECRET,
    FEEDBACK_API_TOKEN: envSource.FEEDBACK_API_TOKEN,
    FEEDBACK_APP_ID: envSource.FEEDBACK_APP_ID,
    OTEL_EXPORTER_OTLP_ENDPOINT: envSource.OTEL_EXPORTER_OTLP_ENDPOINT,
    OTEL_ACCESS_CLIENT_ID: envSource.OTEL_ACCESS_CLIENT_ID,
    OTEL_ACCESS_CLIENT_SECRET: envSource.OTEL_ACCESS_CLIENT_SECRET,
    OTEL_ALLOW_INSECURE_INTERNAL: envSource.OTEL_ALLOW_INSECURE_INTERNAL,
    OTEL_SERVICE_NAME: envSource.OTEL_SERVICE_NAME,
    OTEL_SERVICE_VERSION: envSource.OTEL_SERVICE_VERSION,
  };
}
