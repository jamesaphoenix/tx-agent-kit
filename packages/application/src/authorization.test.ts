import { run, type EdgeEnv } from "@tx-agent-kit/runtime";
import type { Effect } from "effect";
import { afterEach, beforeEach, expect, it } from "vitest";
import { systemAdministrator } from "./authorization";
import { memoryD1 } from "./memory-d1.test-support";

let harness: Effect.Success<ReturnType<typeof memoryD1>>;
beforeEach(async () => {
  harness = await run(memoryD1({ SYSTEM_ADMIN_EMAILS: "Admin@Example.test" }));
});
afterEach(() => run(harness.dispose));

const user = (env: EdgeEnv, id: string, verified: boolean) =>
  env.CONTROL_DB.prepare(
    "INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, 'Admin', 'admin@example.test', ?, 0, 0)",
  )
    .bind(id, verified ? 1 : 0)
    .run();

const actor = (userId: string) => ({ userId, headers: new Headers() });

it("does not grant system administration to an unverified listed email", async () => {
  const { env } = harness;
  await user(env, "squatter", false);
  await expect(run(systemAdministrator(env, actor("squatter")))).resolves.toBe(
    false,
  );
});

it("grants system administration to a verified listed email", async () => {
  const { env } = harness;
  await user(env, "admin", true);
  await expect(run(systemAdministrator(env, actor("admin")))).resolves.toBe(
    true,
  );
});

it("trusts listed local accounts, which have no verification flow", async () => {
  const { env } = harness;
  await user(env, "local-admin", false);
  await expect(
    run(
      systemAdministrator({ ...env, ENVIRONMENT: "local" }, actor("local-admin")),
    ),
  ).resolves.toBe(true);
});
