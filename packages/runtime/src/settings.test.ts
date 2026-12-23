import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DatabaseVariables,
  SettingsSchema,
  TemporalVariables,
  localSettings,
  readDatabaseUrls,
  readSettings,
} from "./settings";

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
        TRUST_PROXY: "2",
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
      TRUST_PROXY: 2,
      STRIPE_SECRET_KEY: "sk_test_1",
    });
  });

  it("gives a local process no key that charges cards or sends emails, unless it asks for them", () => {
    const keys = { STRIPE_SECRET_KEY: "sk_test_1", RESEND_API_KEY: "re_1" };
    expect(readSettings(keys)).toEqual(localSettings);
    expect(readSettings({ ...keys, LOCAL_EXTERNAL_EFFECTS: "false" })).toEqual({
      ...localSettings,
      LOCAL_EXTERNAL_EFFECTS: "false",
    });
    expect(readSettings({ ...keys, LOCAL_EXTERNAL_EFFECTS: "true" })).toMatchObject(keys);
    expect(readSettings({ ...deployed, ...keys })).toMatchObject(keys);
  });

  it.each([
    ["no environment", { ENVIRONMENT: undefined }, "ENVIRONMENT"],
    ["the local environment", { ENVIRONMENT: "local" }, "ENVIRONMENT"],
    ["an unknown environment", { ENVIRONMENT: "qa" }, "ENVIRONMENT"],
    ["no address", { APP_URL: "" }, "APP_URL"],
    ["no secret", { AUTH_SECRET: undefined }, "AUTH_SECRET"],
    ["no shard", { DEFAULT_SHARD: undefined }, "DEFAULT_SHARD"],
    ["proxies that are not counted", { TRUST_PROXY: "true" }, "TRUST_PROXY"],
    ["fewer than no proxies", { TRUST_PROXY: "-1" }, "TRUST_PROXY"],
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
  const addresses = {
    POSTGRES_CONTROL_DB_URL: "postgres://localhost/control",
    POSTGRES_SHARD_0_URL: "postgres://localhost/shard_0",
    POSTGRES_SHARD_1_URL: "postgres://localhost/shard_1",
  };

  it("reads one address per database", () => {
    expect(readDatabaseUrls(addresses)).toEqual({
      CONTROL_DB: "postgres://localhost/control",
      SHARD_0: "postgres://localhost/shard_0",
      SHARD_1: "postgres://localhost/shard_1",
    });
  });

  it("refuses a schema parameter, which the driver ignores, without repeating the address", () => {
    const read = () =>
      readDatabaseUrls({
        ...addresses,
        POSTGRES_SHARD_1_URL: "postgres://app:secret@localhost/app?sslmode=require&schema=staging",
      });
    expect(read).toThrow("Give each environment databases of its own");
    expect(read).toThrow("POSTGRES_SHARD_1_URL");
    expect(read).not.toThrow("secret");
  });

  it.each([
    "postgres://localhost/control",
    "postgresql://other:secret@localhost:5432/control?sslmode=require",
  ])("refuses the control database as a shard, here as %s", (address) => {
    const read = () => readDatabaseUrls({ ...addresses, POSTGRES_SHARD_0_URL: address });
    expect(read).toThrow("This is the control database");
    expect(read).toThrow("POSTGRES_SHARD_0_URL");
    expect(read).not.toThrow("secret");
  });

  it("accepts one database for both shards, and one for every plane when the options choose a schema", () => {
    const schemaOf = (name: string) => `postgres://localhost/app?options=-c search_path=${name}`;
    for (const accepted of [
      { ...addresses, POSTGRES_SHARD_1_URL: addresses.POSTGRES_SHARD_0_URL },
      {
        POSTGRES_CONTROL_DB_URL: schemaOf("control"),
        POSTGRES_SHARD_0_URL: schemaOf("shard_0"),
        POSTGRES_SHARD_1_URL: schemaOf("shard_1"),
      },
    ])
      expect(Object.values(readDatabaseUrls(accepted))).toEqual(Object.values(accepted));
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

// `op inject` and `op run` only pass on what a template lists, so a setting that is missing there
// can never be set.
it.each([
  ".env.example",
  "deploy/env/staging.env.template",
  "deploy/env/prod.env.template",
])("%s lists every setting", async (path) => {
  const template = await readFile(
    resolve(import.meta.dirname, "../../..", path),
    "utf8",
  );
  const listed = Array.from(template.matchAll(/^(?:# )?([A-Z][A-Z0-9_]*)=/gm), ([, name]) => name);
  const setElsewhere = [
    // The Dockerfile and docker-compose.deploy.yml.
    "ASSETS_DIR",
    "RELEASE_COMMIT",
    // The process itself.
    "OTEL_SERVICE_NAME",
    // pnpm dev.
    "WORKTREE_ID",
    ...(path === ".env.example" ? [] : ["LOCAL_EXTERNAL_EFFECTS", "SENTRY_SPOTLIGHT"]),
  ];
  const settings = [
    SettingsSchema,
    DatabaseVariables,
    ...TemporalVariables.members,
  ].flatMap(({ fields }) => Object.keys(fields));
  expect(
    [...new Set(settings)].filter(
      (name) => !listed.includes(name) && !setElsewhere.includes(name),
    ),
  ).toEqual([]);
});
