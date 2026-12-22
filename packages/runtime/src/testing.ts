// Test-only. Pure Node Postgres test runtime initialized lazily from env vars or explicitly via initTestRuntime().
import { Pool } from "pg";
import { DatabaseBinding, type DatabaseUrls } from "./driver";
import {
  openNodeAppEnv,
  type AppEnv,
  type NodeAppEnvOverrides,
  type OpenedNodeAppEnv,
} from "./env";

let active: OpenedNodeAppEnv | undefined;
let configuredUrls: DatabaseUrls | undefined;
let configuredOverrides: NodeAppEnvOverrides | undefined;

function resolveTestDatabaseUrls(): DatabaseUrls {
  const fallback = process.env.DATABASE_URL;
  const control = process.env.TEST_CONTROL_DB_URL ?? fallback;
  const shard0 = process.env.TEST_SHARD_0_URL ?? fallback;
  const shard1 = process.env.TEST_SHARD_1_URL ?? fallback;
  if (!control || !shard0 || !shard1) {
    throw new Error(
      "Postgres test runtime URLs are not configured. Set TEST_CONTROL_DB_URL, TEST_SHARD_0_URL, and TEST_SHARD_1_URL (or DATABASE_URL), or call initTestRuntime(urls).",
    );
  }
  return {
    CONTROL_DB: control,
    SHARD_0: shard0,
    SHARD_1: shard1,
  };
}

function resolveTestEnvOverrides(): NodeAppEnvOverrides {
  const environment =
    process.env.ENVIRONMENT === "staging" || process.env.ENVIRONMENT === "prod"
      ? process.env.ENVIRONMENT
      : "local";
  return {
    APP_URL: process.env.APP_URL ?? "http://127.0.0.1:4000",
    AUTH_SECRET:
      process.env.AUTH_SECRET ??
      "test-secret-do-not-use-in-production-32chars",
    DEFAULT_SHARD: process.env.DEFAULT_SHARD ?? "shard-0",
    ENVIRONMENT: environment,
    ENABLED_MODULES: process.env.ENABLED_MODULES,
    SYSTEM_ADMIN_EMAILS: process.env.SYSTEM_ADMIN_EMAILS,
    LOCAL_EXTERNAL_EFFECTS: process.env.LOCAL_EXTERNAL_EFFECTS,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    EMAIL_FROM: process.env.EMAIL_FROM,
    STRIPE_PUBLISHABLE_KEY: process.env.STRIPE_PUBLISHABLE_KEY,
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
    STRIPE_PRICE_ID: process.env.STRIPE_PRICE_ID,
    STRIPE_TOPUP_PRICE_ID: process.env.STRIPE_TOPUP_PRICE_ID,
    STRIPE_TOPUP_CREDITS: process.env.STRIPE_TOPUP_CREDITS,
  };
}

function ensureActive(): AppEnv {
  if (!active) {
    const urls = configuredUrls ?? resolveTestDatabaseUrls();
    const overrides = {
      ...resolveTestEnvOverrides(),
      ...configuredOverrides,
    };
    active = openNodeAppEnv({ urls, overrides });
  }
  return active.env;
}

/** A binding for tests that must not reach Postgres: its pool only connects when queried. */
export const offlineDatabase = (): DatabaseBinding =>
  new DatabaseBinding(new Pool());

const OFFLINE_URL = "postgres://offline@127.0.0.1:1/offline";
// The proxy only needs an object of the right shape; every trap reads the active environment.
const placeholder = openNodeAppEnv({
  urls: { CONTROL_DB: OFFLINE_URL, SHARD_0: OFFLINE_URL, SHARD_1: OFFLINE_URL },
}).env;

export const env: AppEnv = new Proxy(placeholder, {
  get(_target, prop) {
    return Reflect.get(ensureActive(), prop);
  },
  set(_target, prop, value) {
    return Reflect.set(ensureActive(), prop, value);
  },
  has(_target, prop) {
    return Reflect.has(ensureActive(), prop);
  },
  ownKeys() {
    return Reflect.ownKeys(ensureActive());
  },
  getOwnPropertyDescriptor(_target, prop) {
    return Reflect.getOwnPropertyDescriptor(ensureActive(), prop);
  },
  deleteProperty(_target, prop) {
    return Reflect.deleteProperty(ensureActive(), prop);
  },
});

export function initTestRuntime(
  urls: DatabaseUrls,
  overrides?: NodeAppEnvOverrides,
): OpenedNodeAppEnv {
  configuredUrls = urls;
  configuredOverrides = overrides;
  if (active) {
    const previous = active;
    active = undefined;
    void previous.dispose();
  }
  const mergedOverrides = {
    ...resolveTestEnvOverrides(),
    ...overrides,
  };
  active = openNodeAppEnv({ urls, overrides: mergedOverrides });
  return active;
}

export const databaseTestRuntime = {
  env,
  ensureOpen(): AppEnv {
    return ensureActive();
  },
  async dispose(): Promise<void> {
    if (!active) return;
    const current = active;
    active = undefined;
    await current.dispose();
  },
};
