import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Readable, Writable } from "node:stream";
import type { PinnedContext } from "./selection";
import { buildServer, discoverCapabilities, resolveFetcher, type McpEnv } from "./server";

export interface McpStdioServerHandle {
  readonly server: Server;
  readonly transport: StdioServerTransport;
  readonly close: () => Promise<void>;
}

/** Start the MCP Server over StdioServerTransport (default mode for coding agents). */
export async function startMcpStdioServer(
  env: McpEnv,
  options?: { readonly stdin?: Readable; readonly stdout?: Writable },
): Promise<McpStdioServerHandle> {
  const appOrigin = new URL(env.APP_URL).origin;
  const apiOrigin = new URL(env.API_URL ?? env.APP_URL).origin;
  const apiFetch = resolveFetcher(env);

  const headers = new Headers({
    "Content-Type": "application/json",
    Origin: appOrigin,
  });
  if (env.AUTH_TOKEN) {
    headers.set("authorization", `Bearer ${env.AUTH_TOKEN}`);
  }
  if (env.API_KEY) {
    headers.set("x-api-key", env.API_KEY);
  }
  const pinned: PinnedContext = {
    ...(env.TENANT_ID
      ? { tenantId: env.TENANT_ID, operatorPinnedTenant: true }
      : {}),
    ...(env.WORKSPACE_ID ? { workspaceId: env.WORKSPACE_ID } : {}),
  };

  const server = buildServer({
    loadAvailable: async () => {
      const discovered = await discoverCapabilities({
        apiOrigin,
        headers,
        pinned,
        apiFetch,
      });
      if (!discovered.ok) {
        await discovered.response.body?.cancel().catch(() => {});
        throw new Error(
          `MCP capability discovery failed (${discovered.response.status})`,
        );
      }
      return discovered.tools;
    },
    pinned,
    apiOrigin,
    headers,
    apiFetch,
  });

  const transport = new StdioServerTransport(options?.stdin, options?.stdout);
  await server.connect(transport);

  return {
    server,
    transport,
    close: async () => {
      await server.close();
    },
  };
}
