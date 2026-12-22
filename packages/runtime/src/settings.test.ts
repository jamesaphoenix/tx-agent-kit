import { describe, expect, it } from "vitest";
import { localSettings, readDatabaseUrls, readSettings } from "./settings";

const deployed = {
  NODE_ENV: "production",
  ENVIRONMENT: "prod",
  APP_URL: "https://app.example.com",
  AUTH_SECRET: "a-very-strong-production-secret-over-32-chars",
  DEFAULT_SHARD: "shard-1",
};

describe("readSettings", () => {
  it("starts a local process with nothing set", () => {
    expect(readSettings({})).toEqual(localSettings);
  });

  it("reads the settings it knows and leaves out empty and unknown ones", () => {
    expect(
      readSettings({
        ...deployed,
        LIFECYCLE_EMAILS: "off",
        STRIPE_SECRET_KEY: " sk_test_1\n",
        RESEND_API_KEY: "",
        SENTRY_DSN: undefined,
        HOME: "/home/node",
      }),
    ).toEqual({
      ENVIRONMENT: "prod",
      APP_URL: deployed.APP_URL,
      AUTH_SECRET: deployed.AUTH_SECRET,
      DEFAULT_SHARD: "shard-1",
      LIFECYCLE_EMAILS: "off",
      STRIPE_SECRET_KEY: "sk_test_1",
    });
  });

  it.each([
    ["no environment", { ENVIRONMENT: undefined }, "ENVIRONMENT"],
    ["the local environment", { ENVIRONMENT: "local" }, "ENVIRONMENT"],
    ["an unknown environment", { ENVIRONMENT: "qa" }, "ENVIRONMENT"],
    ["no address", { APP_URL: "" }, "APP_URL"],
    ["no secret", { AUTH_SECRET: undefined }, "AUTH_SECRET"],
    ["no shard", { DEFAULT_SHARD: undefined }, "DEFAULT_SHARD"],
  ])("does not start a deployed process with %s", (_case, change, name) => {
    expect(() => readSettings({ ...deployed, ...change })).toThrow(name);
  });

  it.each(["too-short", localSettings.AUTH_SECRET])(
    "refuses the secret %s in a deployed process without repeating it",
    (secret) => {
      const read = () => readSettings({ ...deployed, AUTH_SECRET: secret });
      expect(read).toThrow(/at least 32 random characters/);
      expect(read).not.toThrow(secret);
    },
  );
});

describe("readDatabaseUrls", () => {
  it("reads one address per database", () => {
    expect(
      readDatabaseUrls({
        POSTGRES_CONTROL_DB_URL: "postgres://localhost/control",
        POSTGRES_SHARD_0_URL: "postgres://localhost/shard_0",
        POSTGRES_SHARD_1_URL: "postgres://localhost/shard_1",
      }),
    ).toEqual({
      CONTROL_DB: "postgres://localhost/control",
      SHARD_0: "postgres://localhost/shard_0",
      SHARD_1: "postgres://localhost/shard_1",
    });
  });

  it("names every address that is missing instead of falling back to DATABASE_URL", () => {
    const read = () =>
      readDatabaseUrls({
        DATABASE_URL: "postgres://localhost/everything",
        POSTGRES_SHARD_0_URL: "postgres://localhost/shard_0",
      });
    expect(read).toThrow("POSTGRES_CONTROL_DB_URL");
    expect(read).toThrow("POSTGRES_SHARD_1_URL");
    expect(read).not.toThrow("POSTGRES_SHARD_0_URL");
  });
});
