import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { expect, it } from "vitest";
import { signIn } from "../testing";

it("names a field it does not know, instead of ignoring it", async () => {
  const { callApi, headers, tenantId } = await run(signIn(env));
  const features = `http://localhost:3310/api/organizations/${tenantId}/features`;

  const created = await callApi(features, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ title: "Dark mode", descripton: "Easier to read at night" }),
  });
  expect(created.status).toBe(400);
  expect(await created.json()).toEqual({
    _tag: "ValidationError",
    code: "invalid",
    message: expect.stringContaining("descripton"),
  });
  expect(await (await callApi(features, { headers })).json()).toMatchObject({ items: [] });

  const capabilities = await callApi(
    `http://localhost:3310/api/capabilities?tenant=${tenantId}`,
    { headers },
  );
  expect(capabilities.status).toBe(400);
  expect(await capabilities.json()).toMatchObject({
    message: expect.stringContaining('"tenant"'),
  });
});

it("names a query field that is sent to an operation without any", async () => {
  const { callApi, headers, tenantId } = await run(signIn(env));
  const organization = `http://localhost:3310/api/organizations/${tenantId}`;
  const answers = [
    await callApi(`${organization}/credits?workspaceId=other`, { headers }),
    await callApi(`${organization}/features?workspaceId=other`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ title: "Dark mode", description: "" }),
    }),
    await callApi("http://localhost:3310/api/modules?workspaceId=other"),
  ];
  for (const answer of answers) {
    expect(answer.status).toBe(400);
    expect(await answer.json()).toEqual({
      _tag: "ValidationError",
      code: "invalid",
      message: expect.stringContaining('"workspaceId"'),
    });
  }
  const features = await callApi(`${organization}/features`, { headers });
  expect(await features.json()).toMatchObject({ items: [] });

  // A stranger is asked to sign in, whatever else is wrong.
  expect((await callApi(`${organization}/credits?workspaceId=other`)).status).toBe(401);
});

it("answers an unknown path, method or content type with the fields that every error has", async () => {
  const { callApi, headers, tenantId } = await run(signIn(env));
  const features = `http://localhost:3310/api/organizations/${tenantId}/features`;
  for (const answer of [
    await callApi("http://localhost:3310/api/unknown"),
    await callApi("http://localhost:3310/api/auth/unknown"),
    await callApi("http://localhost:3310/mcp/unknown"),
    await callApi(features, { method: "DELETE", headers }),
  ]) {
    expect(answer.status).toBe(404);
    expect(await answer.json()).toEqual({
      _tag: "NotFoundError",
      code: "not_found",
      message: expect.stringContaining("no such"),
    });
  }

  const text = await callApi(features, {
    method: "POST",
    headers: { ...headers, "content-type": "text/plain" },
    body: JSON.stringify({ title: "Dark mode", description: "" }),
  });
  expect(text.status).toBe(415);
  expect(await text.json()).toEqual({
    _tag: "ValidationError",
    code: "invalid",
    message: expect.stringContaining("text/plain"),
  });
});

it("answers a null character with a 400, before the database can fail on it", async () => {
  const { callApi, headers, tenantId } = await run(signIn(env));
  const answers = [
    await callApi("http://localhost:3310/api/auth/callback/google?state=%00"),
    await callApi(`http://localhost:3310/api/organizations/${tenantId}/workspaces`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ name: "\0" }),
    }),
  ];
  for (const answer of answers) {
    expect(answer.status).toBe(400);
    expect(await answer.json()).toMatchObject({ code: "invalid" });
  }
});

it("answers half an emoji and endless nesting with a 400 too", async () => {
  const testEnv = { ...env, ENABLED_MODULES: "campaigns", TEMPORAL_ENABLED: "true" };
  const { callApi, headers, tenantId } = await run(signIn(testEnv));
  const post = (path: string, body: string) =>
    callApi(`http://localhost:3310${path}`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body,
    });
  const createCampaign = (body: string) =>
    post(
      `/api/organizations/${tenantId}/campaigns`,
      JSON.stringify({ name: "Hello", trigger: "x", steps: [{ delayMs: 0, subject: "Hi", body }] }),
    );
  const requestJob = (input: string) =>
    post(
      `/api/organizations/${tenantId}/native-jobs`,
      `{"id":"film","target":"rendering","kind":"film","credits":1,"deadlineAt":${Date.now() + 60_000},"input":${input}}`,
    );
  const registerClient = (client_name: string) =>
    post(
      "/api/auth/oauth2/register",
      JSON.stringify({ client_name, redirect_uris: ["https://example.test/callback"] }),
    );
  const half = "😀".slice(0, 1);

  for (const answer of [
    await createCampaign(half),
    await requestJob(JSON.stringify({ title: half })),
    await requestJob(`${'{"a":'.repeat(2000)}1${"}".repeat(2000)}`),
    await registerClient(half),
  ]) {
    expect(answer.status).toBe(400);
    expect(await answer.json()).toMatchObject({ code: "invalid" });
  }
  // The same requests are fine without the mistake.
  expect((await createCampaign("😀")).status).toBe(200);
  expect((await registerClient("😀")).ok).toBe(true);
});
