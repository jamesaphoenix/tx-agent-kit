import { Effect } from "effect";
import { expect, it } from "vitest";
import { checkDeployment } from "./index";

const secret = "a-very-strong-staging-secret-over-32-chars";
const database = (name: string) => `postgres://app:${secret}@db.example.test/${name}`;
const staging = {
  ENVIRONMENT: "staging",
  APP_URL: "https://staging.example.test",
  AUTH_SECRET: secret,
  DEFAULT_SHARD: "shard-0",
  POSTGRES_CONTROL_DB_URL: database("control"),
  POSTGRES_SHARD_0_URL: database("shard_0"),
  POSTGRES_SHARD_1_URL: database("shard_1"),
};

const check = async (change: Readonly<Record<string, string | undefined>> = {}) => {
  const report = await Effect.runPromise(
    checkDeployment("staging", { connect: false, variables: { ...staging, ...change } }),
  );
  expect(JSON.stringify(report)).not.toContain(secret);
  return {
    ok: report.ok,
    results: Object.fromEntries(report.checks.map(({ id, status }) => [id, status])),
    problems: report.checks
      .filter(({ status }) => status === "fail")
      .map(({ message }) => message)
      .join("\n"),
  };
};

it("accepts complete settings, and says that nothing has tried the databases", async () => {
  expect(await check()).toEqual({
    ok: true,
    results: { secrets: "pass", settings: "pass", database: "warn" },
    problems: "",
  });
});

it.each([
  ["a reference that was not filled in", { RESEND_API_KEY: "op://vault/staging/RESEND_API_KEY" }, "secrets", "RESEND_API_KEY"],
  ["the settings of prod", { ENVIRONMENT: "prod" }, "settings", "prod, not staging"],
  ["no secret", { AUTH_SECRET: "" }, "settings", "AUTH_SECRET"],
  ["an address without https", { APP_URL: "http://staging.example.test" }, "settings", "https://"],
  ["a missing database", { POSTGRES_SHARD_1_URL: undefined }, "database", "POSTGRES_SHARD_1_URL"],
  ["Temporal without an address", { TEMPORAL_ENABLED: "true" }, "temporal", "TEMPORAL_ADDRESS"],
])("fails with %s", async (_case, change, id, problem) => {
  const { ok, results, problems } = await check(change);
  expect(ok).toBe(false);
  expect(results[id]).toBe("fail");
  expect(problems).toContain(problem);
});

it("checks Temporal only in a project that uses it", async () => {
  const { ok, results } = await check({
    TEMPORAL_ENABLED: "true",
    TEMPORAL_ADDRESS: "temporal.example.test:7233",
    TEMPORAL_NAMESPACE: "staging",
  });
  expect({ ok, temporal: results.temporal }).toEqual({ ok: true, temporal: "pass" });
});
