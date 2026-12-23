import { controlTables } from "@domains/organization";
import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Schema } from "effect";
import { assert, expect, it, vi } from "vitest";
import { createApplication } from "../application";
import { createAuth } from "./auth";
const signup = async (app: ReturnType<typeof createApplication>) => {
  const login = await app.auth.api.signUpEmail({
    body: {
      name: "Integration",
      email: crypto.randomUUID() + "@example.test",
      password: "integration-password-123",
    },
  });
  return {
    userId: login.user.id,
    headers: new Headers({ authorization: "Bearer " + login.token }),
    email: login.user.email,
  };
};
it("sets up sign-in for many first requests at once without failing any of them", async () => {
  // A new address has no OAuth resource rows yet, like a product's first page load.
  const APP_URL = `https://${crypto.randomUUID()}.example.test`;
  const setups = await Promise.allSettled(
    Array.from(
      { length: 8 },
      () => createApplication({ ...env, APP_URL }).auth.$context,
    ),
  );
  expect(setups.map((setup) => setup.status)).toEqual(
    setups.map(() => "fulfilled"),
  );
});

it("redeems a device code once into a real session and rejects client substitution", async () => {
  const app = createApplication(env),
    actor = await signup(app);
  const start = await app.auth.api.deviceCode({
    body: { client_id: "tx-agent-kit-cli" },
  });
  await app.auth.api.deviceVerify({
    headers: actor.headers,
    query: { user_code: start.user_code },
  });
  await app.auth.api.deviceApprove({
    headers: actor.headers,
    body: { userCode: start.user_code },
  });
  await expect(
    app.auth.api.deviceToken({
      body: {
        client_id: "foreign-client",
        device_code: start.device_code,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      },
    }),
  ).rejects.toThrow();
  const token = await app.auth.api.deviceToken({
    body: {
      client_id: "tx-agent-kit-cli",
      device_code: start.device_code,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    },
  });
  expect(
    (
      await run(
        app.authenticate(
          new Headers({ authorization: "Bearer " + token.access_token }),
        ),
      )
    )?.userId,
  ).toBe(actor.userId);
  await expect(
    app.auth.api.deviceToken({
      body: {
        client_id: "tx-agent-kit-cli",
        device_code: start.device_code,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      },
    }),
  ).rejects.toThrow();
});
it("keeps answering a CLI that waits for its approval, however often it asks", async () => {
  const app = createApplication(env);
  const start = await app.auth.api.deviceCode({
    body: { client_id: "tx-agent-kit-cli" },
  });
  const answers = new Set<string>();
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    for (let asked = 0; asked < 150; asked++) {
      vi.advanceTimersByTime(5_000);
      const response = await app.auth.handler(
        new Request(env.APP_URL + "/api/auth/device/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_id: "tx-agent-kit-cli",
            device_code: start.device_code,
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          }),
        }),
      );
      const { error } = await Schema.decodeUnknownPromise(
        Schema.Struct({ error: Schema.optionalKey(Schema.String) }),
      )(await response.json());
      answers.add(error ?? `HTTP ${response.status}`);
    }
  } finally {
    vi.useRealTimers();
  }
  expect([...answers]).toEqual(["authorization_pending"]);
});
it("delivers reset and invitation links, changes passwords and accepts only the invited account", async () => {
  const emails: {
    to: string;
    text: string;
  }[] = [];
  const auth = createAuth({
    control: env.CONTROL_DB,
    organizationSchema: controlTables,
    baseURL: env.APP_URL,
    secret: env.AUTH_SECRET,
    sendEmail: async (to, _subject, text) => {
      emails.push({ to, text });
    },
  });
  const app = createApplication(env),
    owner = await signup(app),
    recipient = await signup(app);
  const org = await run(
    app.execute(
      "createOrganization",
      { name: "Invitations", slug: crypto.randomUUID() },
      owner,
    ),
  );
  const invite = await auth.api.createInvitation({
    headers: owner.headers,
    body: { organizationId: org.id, email: recipient.email, role: "member" },
  });
  expect(emails.at(-1)?.text).toContain("/invite/" + invite.id);
  await expect(
    run(app.execute("acceptInvitation", { id: invite.id }, owner)),
  ).rejects.toThrow();
  await run(app.execute("acceptInvitation", { id: invite.id }, recipient));
  expect(
    (await run(app.execute("listOrganizations", {}, recipient))).items.some(
      (row) => row.id === org.id,
    ),
  ).toBe(true);
  await auth.api.requestPasswordReset({
    body: {
      email: recipient.email,
      redirectTo: env.APP_URL + "/reset-password",
    },
  });
  const resetEmail = emails.at(-1);
  assert.exists(resetEmail);
  const token = new URL(resetEmail.text).pathname.split("/").at(-1);
  assert.exists(token);
  await auth.api.resetPassword({
    body: { token, newPassword: "replacement-password-123" },
  });
  await expect(
    auth.api.signInEmail({
      body: { email: recipient.email, password: "integration-password-123" },
    }),
  ).rejects.toThrow();
  expect(
    (
      await auth.api.signInEmail({
        body: { email: recipient.email, password: "replacement-password-123" },
      })
    ).token,
  ).toBeTruthy();
});
it.each(["api:read","op:listOrganizations"])("authenticates a PKCE OAuth token with scope %s", async (scope) => {
  const app = createApplication(env),
    actor = await signup(app),
    redirect = "http://127.0.0.1:12345/callback";
  const client = await app.auth.api.registerOAuthClient({
    body: {
      client_name: "Integration proof",
      application_type: "native",
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
      scope,
    },
  });
  const verifier = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNO";
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  const challenge = btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: redirect,
    scope,
    state: "proof-state",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: env.APP_URL + "/api",
  });
  const response = await app.auth.handler(
    new Request(env.APP_URL + "/api/auth/oauth2/authorize?" + query, {
      headers: actor.headers,
    }),
  );
  expect(response.status).toBe(302);
  const location = response.headers.get("location");
  assert.exists(location);
  const consentURL = new URL(location, env.APP_URL);
  expect(consentURL.searchParams.get("error_description")).toBeNull();
  expect(consentURL.pathname).toBe("/authorize");
  const authorization = actor.headers.get("authorization");
  assert.exists(authorization);
  const consentResponse = await app.auth.handler(
    new Request(env.APP_URL + "/api/auth/oauth2/consent", {
      method: "POST",
      headers: {
        authorization,
        origin: env.APP_URL,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        accept: true,
        oauth_query: consentURL.searchParams.toString(),
      }),
    }),
  );
  expect(consentResponse.status).toBe(200);
  const consent = await Schema.decodeUnknownPromise(
    Schema.Struct({ url: Schema.String }),
  )(await consentResponse.json());
  const code = new URL(consent.url).searchParams.get("code");
  assert.exists(code);
  const tokenResponse = await app.auth.handler(
    new Request(env.APP_URL + "/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.client_id,
        redirect_uri: redirect,
        code,
        code_verifier: verifier,
        resource: env.APP_URL + "/api",
      }),
    }),
  );
  expect(tokenResponse.status).toBe(200);
  const token = await Schema.decodeUnknownPromise(
    Schema.Struct({ access_token: Schema.String }),
  )(await tokenResponse.json());
  const principal = await run(
    app.authenticate(
      new Headers({ authorization: "Bearer " + token.access_token }),
    ),
  );
  expect(principal?.userId).toBe(actor.userId);
  await expect(
    run(
      app.authenticate(
        new Headers({ authorization: "Bearer not-" + token.access_token }),
      ),
    ),
  ).resolves.toBeUndefined();
  const overHttp = await app.auth.handler(
    new Request(env.APP_URL + "/api/auth/verify-access-token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: token.access_token }),
    }),
  );
  expect(overHttp.status).toBe(404);
  expect((await run(app.execute("listOrganizations", {}, principal))).items).toEqual([]);
  await expect(
    run(
      app.execute(
        "createOrganization",
        { name: "Denied", slug: crypto.randomUUID() },
        principal,
      ),
    ),
  ).rejects.toThrow();
});

it.each([
  {
    mistake: "a wrong API key",
    make: (app: ReturnType<typeof createApplication>) =>
      run(app.authenticate(new Headers({ "x-api-key": "org_wrong" }))),
    reason: "Invalid API key",
  },
  {
    mistake: "a Google sign-in that took too long",
    make: (app: ReturnType<typeof createApplication>) =>
      app.auth.handler(
        new Request(`${env.APP_URL}/api/auth/callback/google?state=forgotten&code=1`),
      ),
    reason: "State mismatch",
  },
])("logs $mistake as a warning, because it is no failure of ours", async ({ make, reason }) => {
  const alert = vi.spyOn(console, "error").mockReturnValue(undefined);
  const warning = vi.spyOn(console, "warn").mockReturnValue(undefined);
  await make(createApplication({ ...env, ENVIRONMENT: "staging" }));
  expect(alert).not.toHaveBeenCalled();
  expect(warning).toHaveBeenCalledWith(expect.stringContaining(reason));
});
