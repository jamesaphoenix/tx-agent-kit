import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";
import { startMcpStdioServer } from "./stdio";
import { fakeApi, readReply } from "./testing";

const connect = async (
  variables: Readonly<Record<string, string>>,
  api: ReturnType<typeof fakeApi>,
) => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const server = await startMcpStdioServer(variables, {
    stdin,
    stdout,
    fetch: api.fetch,
  });
  const replies = createInterface({ input: stdout })[Symbol.asyncIterator]();
  return {
    close: () => server.close(),
    send: async (method: "tools/list" | "tools/call", params: object = {}) => {
      stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`,
      );
      const { value } = await replies.next();
      return readReply(value ?? "");
    },
  };
};

it("offers and calls the tools of one organization over stdin and stdout", async () => {
  const api = fakeApi("getCreditAccount", "createOrganization");
  const agent = await connect(
    {
      API_URL: "https://api.example.test/ignored",
      MCP_AUTH_TOKEN: "key",
      MCP_TENANT_ID: "org-1",
    },
    api,
  );
  expect((await agent.send("tools/list")).tools).toEqual([
    "credits_getCreditAccount",
  ]);
  expect(
    await agent.send("tools/call", { name: "credits_getCreditAccount" }),
  ).toEqual({ tools: undefined, failed: false, text: '{"done":true}' });
  for (const params of [
    { name: "credits_getCreditAccount", arguments: { tenantId: "org-2" } },
    { name: "organizations_createOrganization", arguments: { body: {} } },
  ])
    expect((await agent.send("tools/call", params)).failed).toBe(true);
  await agent.close();

  expect(api.calls).toHaveLength(1);
  const [{ url, headers }] = api.calls;
  expect(url).toBe("https://api.example.test/api/organizations/org-1/credits");
  expect(headers.get("authorization")).toBe("Bearer key");
});

it("tells the agent that the API refused", async () => {
  const refusing = {
    ...fakeApi(),
    fetch: async () => new Response(null, { status: 401 }),
  };
  const agent = await connect({}, refusing);
  expect((await agent.send("tools/list")).failed).toBe(true);
  await agent.close();
});
