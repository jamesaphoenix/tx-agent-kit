import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { errorText, filledIn, type Variables } from "@tx-agent-kit/runtime";
import type { Readable, Writable } from "node:stream";
import { buildServer, discoverTools, type ApiAccess } from "./server";

export interface StdioOptions {
  readonly stdin?: Readable;
  readonly stdout?: Writable;
  readonly fetch?: ApiAccess["fetch"];
}

/** An agent only gets to read the message of an error, so the reason has to be a part of it. */
const explain = <Thrown>(error: Thrown) => Promise.reject(new Error(errorText(error)));

/**
 * Serves the tools over stdin and stdout. API_URL is the API to use, and MCP_AUTH_TOKEN an API key
 * or the token of a signed-in person. MCP_TENANT_ID and MCP_WORKSPACE_ID hold every call to one
 * organization and workspace.
 */
export async function startMcpStdioServer(
  variables: Variables,
  { stdin, stdout, fetch = globalThis.fetch }: StdioOptions = {},
) {
  const { API_URL, MCP_AUTH_TOKEN, MCP_TENANT_ID, MCP_WORKSPACE_ID } =
    filledIn(variables);
  const api: ApiAccess = {
    origin: new URL(API_URL ?? "http://127.0.0.1:4000").origin,
    headers: new Headers({
      "content-type": "application/json",
      ...(MCP_AUTH_TOKEN ? { authorization: `Bearer ${MCP_AUTH_TOKEN}` } : {}),
    }),
    fetch: (request) => fetch(request).catch(explain),
    pinned: {
      tenantId: MCP_TENANT_ID,
      workspaceId: MCP_WORKSPACE_ID,
      onlyThisTenant: MCP_TENANT_ID !== undefined,
    },
  };

  const server = buildServer(api, async () => {
    const discovered = await discoverTools(api).catch(explain);
    if (discovered.ok) return discovered.tools;
    await discovered.response.body?.cancel();
    throw new Error(
      `The API did not list its tools (${discovered.response.status})`,
    );
  });
  await server.connect(new StdioServerTransport(stdin, stdout));
  return server;
}
