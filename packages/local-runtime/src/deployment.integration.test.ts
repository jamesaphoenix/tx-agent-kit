import { Effect } from "effect";
import { expect, it } from "vitest";
import { checkDeployment } from "./index";

it("connects to each database when asked to, and names the one that does not answer", async () => {
  const password = "never-print-this";
  const { ok, checks } = await Effect.runPromise(
    checkDeployment("prod", {
      connect: true,
      variables: {
        ENVIRONMENT: "prod",
        APP_URL: "https://app.example.test",
        AUTH_SECRET: "a-very-strong-production-secret-over-32-chars",
        DEFAULT_SHARD: "shard-0",
        POSTGRES_CONTROL_DB_URL: process.env.TEST_CONTROL_DB_URL,
        POSTGRES_SHARD_0_URL: process.env.TEST_SHARD_0_URL,
        // Nothing listens on port 1.
        POSTGRES_SHARD_1_URL: `postgres://app:${password}@127.0.0.1:1/shard_1`,
      },
    }),
  );
  expect(ok).toBe(false);
  expect(
    checks.filter(({ id }) => id === "database").map(({ status, message }) => [status, message]),
  ).toEqual([
    ["pass", "CONTROL_DB answers."],
    ["pass", "SHARD_0 answers."],
    ["fail", expect.stringMatching(/^SHARD_1 does not answer: /)],
  ]);
  expect(JSON.stringify(checks)).not.toContain(password);
});
