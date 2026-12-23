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
