import { run, type EdgeEnv } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { expect, it } from "vitest";
import { createApplication } from "../application";
import { systemAdministrator } from "./authorization";

const signUpListed = async (verified: boolean) => {
  const email = `admin-${crypto.randomUUID()}@example.test`;
  const { user } = await createApplication(env).auth.api.signUpEmail({
    body: { email, name: "Admin", password: "admin-test-password-123" },
  });
  if (verified)
    await env.CONTROL_DB.prepare(
      'UPDATE "user" SET email_verified = ? WHERE id = ?',
    )
      .bind(1, user.id)
      .run();
  const isAdmin = (environment: EdgeEnv["ENVIRONMENT"]) =>
    run(
      systemAdministrator(
        {
          ...env,
          ENVIRONMENT: environment,
          SYSTEM_ADMIN_EMAILS: email.toUpperCase(),
        },
        { userId: user.id, headers: new Headers() },
      ),
    );
  return { isAdmin };
};

it("does not grant system administration to an unverified listed email", async () => {
  const { isAdmin } = await signUpListed(false);
  expect(await isAdmin("staging")).toBe(false);
});

it("grants system administration to a verified listed email", async () => {
  const { isAdmin } = await signUpListed(true);
  expect(await isAdmin("staging")).toBe(true);
});

it("trusts listed local accounts, which have no verification flow", async () => {
  const { isAdmin } = await signUpListed(false);
  expect(await isAdmin("local")).toBe(true);
});
