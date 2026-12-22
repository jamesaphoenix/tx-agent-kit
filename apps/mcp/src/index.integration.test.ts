import { createApplication, operations } from "@tx-agent-kit/application";
import { run, type JsonObject } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Schema } from "effect";
import { afterAll, assert, beforeAll, expect, it } from "vitest";
import { startApiServer, type ApiServerHandle } from "../../api/src/server";
import { startMcpHttpServer, type McpHttpServerHandle } from "./node-http";

const decodeRpc = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.optional(
        Schema.Struct({
          tools: Schema.optional(Schema.Array(Schema.Struct({ name: Schema.String }))),
          isError: Schema.optional(Schema.Boolean),
          content: Schema.optional(Schema.Array(Schema.Struct({ text: Schema.String }))),
        }),
      ),
      error: Schema.optional(Schema.Json),
    }),
  ),
);
const readRpc = async (response: Response) => decodeRpc(await response.text());

let apiServer: ApiServerHandle;
let mcpServer: McpHttpServerHandle;

beforeAll(async () => {
  apiServer = await startApiServer(env, { port: 0, host: "127.0.0.1" });
  env.APP_URL = apiServer.url;
  mcpServer = await startMcpHttpServer(
    { APP_URL: apiServer.url },
    { port: 0, host: "127.0.0.1" },
  );
});

afterAll(async () => {
  await mcpServer?.close();
  await apiServer?.close();
});

it("uses the live Node API and MCP servers for scope, authentication and tenant isolation", async () => {
  const app = createApplication(env);
  const login = await app.auth.api.signUpEmail({
    body: {
      name: "MCP",
      email: crypto.randomUUID() + "@example.test",
      password: "mcp-integration-password-123",
    },
  });
  const actor = {
    userId: login.user.id,
    headers: new Headers({ authorization: "Bearer " + login.token }),
  };
  const org = await run(
    app.execute(
      "createOrganization",
      { name: "MCP", slug: crypto.randomUUID() },
      actor,
    ),
  );
  const key = await run(
    app.execute(
      "createApiKey",
      {
        tenantId: org.id,
        name: "Read credits",
        operations: ["getCreditAccount"],
      },
      actor,
    ),
  );

  const call = (
    method: string,
    params?: JsonObject,
    token?: string,
    origin?: string,
    query = "",
  ) =>
    fetch(`${mcpServer.url}/mcp${query}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(token ? { authorization: "Bearer " + token } : {}),
        ...(origin ? { origin } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });

  expect((await call("tools/list")).status).toBe(401);
  expect(
    (await call("tools/list", {}, key.key, "https://foreign.example")).status,
  ).toBe(403);
  const listed = await call("tools/list", {}, key.key);
  expect(listed.status).toBe(200);
  const body = await readRpc(listed);
  expect(body.result?.tools?.map((t) => t.name)).toEqual([
    "credits_getCreditAccount",
  ]);
  const balance = await call(
    "tools/call",
    { name: "credits_getCreditAccount", arguments: { tenantId: org.id } },
    key.key,
  );
  const value = await readRpc(balance);
  expect(value.result?.isError).toBe(false);
  expect(JSON.parse(value.result?.content?.[0]?.text ?? "{}").tenantId).toBe(org.id);
  const denied = await call(
    "tools/call",
    { name: "credits_getCreditAccount", arguments: { tenantId: "foreign" } },
    key.key,
  );
  expect((await readRpc(denied)).result?.isError).toBe(true);
  const selected = await call(
    "tools/call",
    { name: "credits_getCreditAccount", arguments: { tenantId: "foreign" } },
    key.key,
    undefined,
    `?tenantId=${org.id}`,
  );
  expect((await readRpc(selected)).result?.isError).toBe(true);
  expect(
    (await call("tools/list", {}, key.key, undefined, "?tenantId=foreign"))
      .status,
  ).toBe(403);
  const operation = operations.find((op) => op.id === "getCreditAccount");
  assert(operation);
  const original = operation.surfaces;
  try {
    operation.surfaces = { mcp: "CLI and HTTP interface only" };
    const hidden = await call("tools/list", {}, key.key);
    expect((await readRpc(hidden)).result?.tools).toEqual([]);
    const bypass = await call(
      "tools/call",
      { name: "credits_getCreditAccount", arguments: { tenantId: org.id } },
      key.key,
    );
    expect((await readRpc(bypass)).error).toBeTruthy();
  } finally {
    if (original === undefined) delete operation.surfaces;
    else operation.surfaces = original;
  }
  await run(
    app.execute("revokeApiKey", { tenantId: org.id, id: key.id }, actor),
  );
  expect((await call("tools/list", {}, key.key)).status).toBe(401);
});
