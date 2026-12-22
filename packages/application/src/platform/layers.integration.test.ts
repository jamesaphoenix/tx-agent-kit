import { Credits } from "@tx-agent-kit/credits";
import { EmailDelivery } from "@tx-agent-kit/email";
import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect, Layer } from "effect";
import { assert, expect, it } from "vitest";
import { createApplication } from "../application";
import { inTenant } from "./context";

it("captures an injected email Layer before Better Auth constructs its callbacks", async () => {
  const messages: { to: string; text: string; key: string }[] = [];
  const email = Layer.succeed(EmailDelivery, {
    send: (to, _subject, text, key) =>
      Effect.sync(() => {
        messages.push({ to, text, key });
      }),
  });
  const app = createApplication(env, { email });
  const address = crypto.randomUUID() + "@example.test";
  await app.auth.api.signUpEmail({
    body: {
      name: "Layer test",
      email: address,
      password: "layer-test-password-123",
    },
  });
  await app.auth.api.requestPasswordReset({
    body: { email: address, redirectTo: env.APP_URL + "/reset-password" },
  });
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({
    to: address,
    key: expect.stringMatching(/^reset:/),
    text: expect.stringContaining("/api/auth/reset-password/"),
  });
});

it("keeps tenant service captures isolated within one Effect and across concurrent invocations", async () => {
  const app = createApplication(env);
  const login = await app.auth.api.signUpEmail({
    body: {
      email: crypto.randomUUID() + "@example.test",
      name: "Tenant test",
      password: "layer-test-password-123",
    },
  });
  const actor = {
    userId: login.user.id,
    headers: new Headers({ authorization: `Bearer ${login.token}` }),
  };
  const first = await run(
    app.execute(
      "createOrganization",
      { name: "First", slug: crypto.randomUUID() },
      actor,
    ),
  );
  const second = await run(
    app.execute(
      "createOrganization",
      { name: "Second", slug: crypto.randomUUID() },
      actor,
    ),
  );
  const credit = <A>(
    id: string,
    f: (
      s: typeof Credits.Service,
    ) => Effect.Effect<A, import("@tx-agent-kit/runtime").DomainError>,
  ) => inTenant(env, id, Credits.use(f), Credits.Live);
  const balances = await run(
    Effect.gen(function* () {
      yield* credit(first.id, (s) => s.grant("fixture", 17));
      yield* credit(second.id, (s) => s.grant("fixture", 31));
      return yield* Effect.all(
        [
          credit(first.id, (s) => s.account()),
          credit(second.id, (s) => s.account()),
        ],
        { concurrency: "unbounded" },
      );
    }),
  );
  expect(balances.map((row) => [row.tenantId, row.balance])).toEqual([
    [first.id, 17],
    [second.id, 31],
  ]);
});

it("allows token-only unsubscribe without granting anonymous tenant access", async () => {
  const app = createApplication(env);
  const login = await app.auth.api.signUpEmail({
    body: {
      email: crypto.randomUUID() + "@example.test",
      name: "Subscriber",
      password: "layer-test-password-123",
    },
  });
  const actor = {
    userId: login.user.id,
    headers: new Headers({ authorization: `Bearer ${login.token}` }),
  };
  const org = await run(
    app.execute(
      "createOrganization",
      { name: "Subscriber", slug: crypto.randomUUID() },
      actor,
    ),
  );
  await run(
    app.execute(
      "setEmailPreferences",
      { tenantId: org.id, subscribed: true },
      actor,
    ),
  );
  const [preference] = await run(
    app.execute("emailPreferences", { tenantId: org.id }, actor),
  );
  expect("token" in preference).toBe(false);
  const stored = await env.SHARD_0.prepare(
    "SELECT token FROM email_preferences WHERE tenant_id = ? AND id = ?",
  )
    .bind(org.id, preference.id)
    .first<{ token: string }>();
  expect(stored?.token).toBeTruthy();
  assert.exists(stored);
  await expect(
    run(
      app.execute("unsubscribe", { tenantId: org.id, token: stored.token }),
    ),
  ).resolves.toEqual({ ok: true });
  expect(
    (await run(app.execute("emailPreferences", { tenantId: org.id }, actor)))[0]
      .unsubscribedAt,
  ).not.toBeNull();
  await expect(
    run(app.execute("getCreditAccount", { tenantId: org.id })),
  ).rejects.toMatchObject({ code: "unauthorized" });
});
