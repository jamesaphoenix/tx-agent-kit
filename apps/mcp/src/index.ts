import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { startMcpHttpServer } from "./node-http";
import type { McpEnv } from "./server";
import { shutdownTimeoutMs } from "./shutdown";
import { startMcpStdioServer } from "./stdio";

function readProcessMcpEnv(): McpEnv {
  const apiUrl = process.env.API_URL;
  const authToken = process.env.MCP_AUTH_TOKEN ?? process.env.TX_AUTH_TOKEN;
  const apiKey = process.env.MCP_API_KEY ?? process.env.TX_API_KEY;
  const tenantId = process.env.MCP_TENANT_ID ?? process.env.TX_TENANT_ID;
  const workspaceId =
    process.env.MCP_WORKSPACE_ID ?? process.env.TX_WORKSPACE_ID;
  return {
    APP_URL: process.env.APP_URL ?? "http://127.0.0.1:4000",
    ...(apiUrl ? { API_URL: apiUrl } : {}),
    ...(authToken ? { AUTH_TOKEN: authToken } : {}),
    ...(apiKey ? { API_KEY: apiKey } : {}),
    ...(tenantId ? { TENANT_ID: tenantId } : {}),
    ...(workspaceId ? { WORKSPACE_ID: workspaceId } : {}),
  };
}

async function runCli(): Promise<void> {
  const env = readProcessMcpEnv();
  const useHttp =
    process.argv.includes("--http") || process.env.MCP_TRANSPORT === "http";

  if (useHttp) {
    const port = Number(process.env.MCP_PORT ?? process.env.PORT ?? 4001);
    const host = process.env.MCP_HOST ?? "127.0.0.1";
    const handle = await startMcpHttpServer(env, { port, host });
    console.info(`MCP Streamable HTTP server listening on ${handle.url}/mcp`);
    let closing = false;
    const shutdown = async () => {
      if (closing) return;
      closing = true;
      await handle.close();
      process.exit(0);
    };
    const onSignal = () => {
      void shutdown().catch(() => process.exit(1));
    };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    return;
  }

  const handle = await startMcpStdioServer(env);
  console.error(
    `MCP stdio server connected (target=${env.API_URL ?? env.APP_URL})`,
  );
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    const timeoutMs = shutdownTimeoutMs();
    await Promise.race([
      handle.close(),
      new Promise<void>((resolveTimeout) => {
        const timer = setTimeout(resolveTimeout, timeoutMs);
        timer.unref?.();
      }),
    ]);
    process.exit(0);
  };
  const onSignal = () => {
    void shutdown().catch(() => process.exit(1));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  void runCli().catch((error) => {
    console.error("Failed to start MCP server", error);
    process.exit(1);
  });
}
