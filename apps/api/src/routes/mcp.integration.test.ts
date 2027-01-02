import { createApplication, operations } from "@tx-agent-kit/application";
import { run, type JsonObject } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Schema } from "effect";
import { assert, expect, it } from "vitest";
import { apiFetch, signIn } from "../testing";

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
const decodePage = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      items: Schema.Array(Schema.Struct({ title: Schema.String })),
      nextCursor: Schema.NullOr(Schema.String),
    }),
  ),
);

const post = (query: string, init: RequestInit, callApi = apiFetch(env)) =>
  callApi(`${env.APP_URL}/mcp${query}`, { method: "POST", ...init });

it("offers a key only what it may do, in the organization it belongs to", async () => {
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
        operations: ["op:getCreditAccount"],
      },
      actor,
    ),
  );

  const call = (
    method: string,
    options: {
      readonly params?: JsonObject;
      readonly token?: string;
      readonly origin?: string;
      readonly query?: string;
    } = {},
  ) =>
    post(options.query ?? "", {
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(options.token ? { authorization: "Bearer " + options.token } : {}),
        ...(options.origin ? { origin: options.origin } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: options.params }),
    });

  expect((await call("tools/list")).status).toBe(401);
  expect(
    (await call("tools/list", { params: {}, token: key.key, origin: "https://foreign.example" }))
      .status,
  ).toBe(403);
  const listed = await call("tools/list", { params: {}, token: key.key });
  expect(listed.status).toBe(200);
  const body = await readRpc(listed);
  expect(body.result?.tools?.map((t) => t.name)).toEqual([
    "credits_getCreditAccount",
  ]);
  const balance = await call("tools/call", {
    params: { name: "credits_getCreditAccount", arguments: { tenantId: org.id } },
    token: key.key,
  });
  const value = await readRpc(balance);
  expect(value.result?.isError).toBe(false);
  expect(JSON.parse(value.result?.content?.[0]?.text ?? "{}").tenantId).toBe(org.id);
  const denied = await call("tools/call", {
    params: { name: "credits_getCreditAccount", arguments: { tenantId: "foreign" } },
    token: key.key,
  });
  expect((await readRpc(denied)).result?.isError).toBe(true);
  const selected = await call("tools/call", {
    params: { name: "credits_getCreditAccount", arguments: { tenantId: "foreign" } },
    token: key.key,
    query: `?tenantId=${org.id}`,
  });
  expect((await readRpc(selected)).result?.isError).toBe(true);
  expect(
    (await call("tools/list", { params: {}, token: key.key, query: "?tenantId=foreign" })).status,
  ).toBe(403);
  const operation = operations.find((op) => op.id === "getCreditAccount");
  assert(operation);
  const original = operation.surfaces;
  try {
    operation.surfaces = { mcp: "CLI and HTTP interface only" };
    const hidden = await call("tools/list", { params: {}, token: key.key });
    expect((await readRpc(hidden)).result?.tools).toEqual([]);
    const bypass = await call("tools/call", {
      params: { name: "credits_getCreditAccount", arguments: { tenantId: org.id } },
      token: key.key,
    });
    expect((await readRpc(bypass)).error).toBeTruthy();
  } finally {
    if (original === undefined) delete operation.surfaces;
    else operation.surfaces = original;
  }
  await run(
    app.execute("revokeApiKey", { tenantId: org.id, id: key.id }, actor),
  );
  expect((await call("tools/list", { params: {}, token: key.key })).status).toBe(401);
});

it("returns a page from a list tool, and the next page for its cursor", async () => {
  const { client, headers, tenantId } = await run(signIn(env));
  for (const title of ["Tag 3", "Other", "Tag 1", "Tag 2"])
    await run(
      client.features.createFeature({ params: { tenantId }, payload: { title, description: "" } }),
    );
  const readPage = async (paging: JsonObject) => {
    const response = await post("", {
      headers: {
        ...headers,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "features_listFeatures",
          arguments: {
            tenantId,
            limit: 2,
            sortBy: "title",
            sortOrder: "asc",
            "filter.title.contains": "Tag",
            ...paging,
          },
        },
      }),
    });
    return decodePage((await readRpc(response)).result?.content?.[0]?.text);
  };

  const first = await readPage({});
  expect(first).toEqual({
    items: [{ title: "Tag 1" }, { title: "Tag 2" }],
    nextCursor: expect.any(String),
  });
  expect(await readPage({ cursor: first.nextCursor })).toEqual({
    items: [{ title: "Tag 3" }],
    nextCursor: null,
  });
});

it("counts a tool call once against the limit of its caller", async () => {
  const counted: string[] = [];
  const { callApi, headers, tenantId } = await run(
    signIn({
      ...env,
      RATE_LIMITER: {
        limit: async ({ key }: { readonly key: string }) => ({ success: counted.push(key) === 1 }),
      },
    }),
  );
  const createWorkspace = (name: string) =>
    post(
      "",
      {
        headers: {
          ...headers,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "workspace_createWorkspace", arguments: { tenantId, body: { name } } },
        }),
      },
      callApi,
    );
  expect((await readRpc(await createWorkspace("Design"))).result?.isError).toBe(false);
  expect(counted).toEqual(["local"]);
  expect((await createWorkspace("Support")).status).toBe(429);
});

it("refuses a call over a megabyte before it asks who is calling", async () => {
  const response = await post("", { body: "a".repeat(1024 * 1024 + 1) });
  expect(response.status).toBe(413);
});
