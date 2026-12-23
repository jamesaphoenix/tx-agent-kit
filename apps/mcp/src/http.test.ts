import { describe, expect, it } from "vitest";
import { handleMcp } from "./http";
import type { ApiAccess } from "./server";
import { fakeApi, readReply } from "./testing";

const APP_URL = "https://app.example.test";

interface McpMessage {
  readonly method?: "tools/list" | "tools/call";
  readonly params?: object;
  readonly query?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

const post = (
  { fetch }: Pick<ApiAccess, "fetch">,
  { method = "tools/list", params, query = "", headers }: McpMessage = {},
) =>
  handleMcp(
    new Request(`${APP_URL}/mcp${query}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    { APP_URL: `${APP_URL}/ignored/`, fetch },
  );

const listTools = async (api: ReturnType<typeof fakeApi>, query = "") =>
  readReply(await (await post(api, { query })).text()).tools;

const callTool = async (
  api: ReturnType<typeof fakeApi>,
  name: string,
  args: object,
  query = "",
) =>
  readReply(
    await (
      await post(api, {
        method: "tools/call",
        params: { name, arguments: args },
        query,
      })
    ).text(),
  );

describe("the caller", () => {
  const traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";

  it("is passed on to the API, with the trace of the request", async () => {
    const api = fakeApi("getCreditAccount");
    const headers = {
      authorization: "Bearer key",
      cookie: "session=1",
      "x-api-key": "key",
      traceparent,
      tracestate: "vendor=1",
    };
    await post(api, {
      method: "tools/call",
      params: {
        name: "credits_getCreditAccount",
        arguments: { tenantId: "org-1" },
      },
      headers,
    });
    for (const request of [...api.discoveries, ...api.calls])
      expect(Object.fromEntries(request.headers)).toEqual({
        ...headers,
        "content-type": "application/json",
        origin: APP_URL,
      });
    expect(api.discoveries).toHaveLength(1);
    expect(api.calls).toHaveLength(1);
  });

  it("does not get an invalid trace through", async () => {
    const api = fakeApi();
    await post(api, {
      headers: { traceparent: "malformed", tracestate: "vendor=1" },
    });
    const { headers } = api.discoveries[0];
    expect(headers.has("traceparent")).toBe(false);
    expect(headers.has("tracestate")).toBe(false);
  });

  it("is asked to sign in when the API does not know them", async () => {
    const refusal = await post({
      fetch: async () => new Response("Sign in first", { status: 401 }),
    });
    expect(refusal.status).toBe(401);
    expect(await refusal.text()).toBe("Sign in first");
    expect(refusal.headers.get("www-authenticate")).toContain(
      `${APP_URL}/.well-known/oauth-protected-resource/mcp`,
    );
    const forbidden = await post({
      fetch: async () => new Response("Forbidden", { status: 403 }),
    });
    expect(forbidden.status).toBe(403);
  });
});

it("fails, and says why, when the API does not answer with its operations", async () => {
  await expect(post({ fetch: async () => new Response("{}") })).rejects.toMatchObject({
    code: "unavailable",
    message: "The API did not say what the caller may do.",
    cause: { _tag: "SchemaError" },
  });
  await expect(
    post({ fetch: async () => new Response(null, { status: 503 }) }),
  ).rejects.toMatchObject({
    code: "unavailable",
    message: "The API did not list its tools (503).",
  });
});

it("refuses other websites and batches before it calls the API", async () => {
  const api = fakeApi();
  for (const origin of ["https://evil.example.test", ""]) {
    const refusal = await post(api, { headers: { origin } });
    expect(refusal.status).toBe(403);
    expect(await refusal.json()).toMatchObject({ code: "forbidden" });
  }
  const batch = await handleMcp(
    new Request(`${APP_URL}/mcp`, {
      method: "POST",
      body: JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "tools/list" }]),
    }),
    { APP_URL, fetch: api.fetch },
  );
  expect(batch.status).toBe(400);
  expect(await batch.json()).toMatchObject({ code: "invalid" });
  expect(api.discoveries).toEqual([]);

  expect((await post(api, { headers: { origin: APP_URL } })).status).toBe(200);
});

it.each(["..", ".", "", "a/b", "a\\b", "a%2fb", "bad\nid", "\ud800"])(
  "never puts %j into the path of a request",
  async (id) => {
    const api = fakeApi("getWorkspace");
    const reply = await callTool(api, "workspace_getWorkspace", {
      tenantId: "org-1",
      id,
    });
    expect(reply.failed).toBe(true);
    expect(api.calls).toEqual([]);
  },
);

it.each(["not-an-object", [1, 2], null, 42])(
  "refuses %j as the body of a call",
  async (body) => {
    const api = fakeApi("createInvitation");
    const reply = await callTool(
      api,
      "members_createInvitation",
      { body },
      "?tenantId=org-1",
    );
    expect(reply.text).toContain("plain JSON object");
    expect(api.calls).toEqual([]);
  },
);

it.each([
  ["features_createFeature", "descripton", { tenantId: "org-1", descripton: "Typo", body: { title: "New" } }],
  ["features_listFeatures", "filters", { tenantId: "org-1", filters: { status: "done" } }],
  ["features_listFeatures", "body", { tenantId: "org-1", body: { "filter.status.eq": "done" } }],
])("refuses a call of %s that names %s, which the tool does not list", async (tool, name, args) => {
  const api = fakeApi("createFeature", "listFeatures");
  const reply = await callTool(api, tool, args);
  expect(reply.failed).toBe(true);
  expect(reply.text).toContain(name);
  expect(api.calls).toEqual([]);
});

describe("an organization and workspace in the URL", () => {
  const query = "?tenantId=org-1&workspaceId=ws-1";

  it("are filled in where a call leaves them out", async () => {
    const api = fakeApi("getWorkspace", "createInvitation");
    await callTool(api, "workspace_getWorkspace", {}, query);
    await callTool(
      api,
      "members_createInvitation",
      { body: { email: "user@example.test" } },
      query,
    );
    const [workspace, invitation] = api.calls;
    expect(new URL(workspace.url).pathname).toBe(
      "/api/organizations/org-1/workspaces/ws-1",
    );
    expect(new URL(invitation.url).pathname).toBe(
      "/api/organizations/org-1/invitations",
    );
    expect(await invitation.json()).toEqual({
      email: "user@example.test",
      workspaceId: "ws-1",
    });
  });

  it.each([
    ["members_createInvitation", { body: { workspaceId: "ws-2" } }],
    ["members_createInvitation", { tenantId: "org-2" }],
    ["workspace_deleteWorkspace", { id: "ws-2" }],
    ["workspace_assignWorkspaceMember", { id: "ws-2", body: { userId: "u" } }],
  ])("refuse a call of %s with %j", async (tool, args) => {
    const api = fakeApi(
      "createInvitation",
      "deleteWorkspace",
      "assignWorkspaceMember",
    );
    const reply = await callTool(api, tool, args, query);
    expect(reply.text).toContain("selected MCP context");
    expect(api.calls).toEqual([]);
  });

  it("hide the creation of another workspace", async () => {
    const api = fakeApi("createWorkspace", "getWorkspace");
    expect(await listTools(api, query)).toEqual(["workspace_getWorkspace"]);
    const reply = await callTool(
      api,
      "workspace_createWorkspace",
      { body: { name: "Second" } },
      query,
    );
    expect(reply.failed).toBe(true);
    expect(api.calls).toEqual([]);
  });

  it("count as left out when they are empty", async () => {
    const api = fakeApi("createOrganization");
    expect(await listTools(api, "?tenantId=&workspaceId=")).toEqual([
      "organizations_createOrganization",
    ]);
    expect(new URL(api.discoveries[0].url).search).toBe("");
  });
});
