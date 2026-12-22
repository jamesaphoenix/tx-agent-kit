import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { traceCarrier } from "@tx-agent-kit/runtime";
import { Option, Schema } from "effect";
import { buildServer, discoverTools, type ApiAccess } from "./server";

const decodeJson = Schema.decodeOption(Schema.fromJsonString(Schema.Json));

const FORWARDED_HEADERS = ["authorization", "cookie", "x-api-key"];

export interface McpHttpOptions {
  readonly APP_URL: string;
  readonly fetch: ApiAccess["fetch"];
}

/**
 * Answers MCP over HTTP. The API serves this at /mcp and has limited the size of the body by then.
 * `?tenantId=` and `?workspaceId=` hold the calls of a connection to one organization and workspace.
 */
export function createMcpFetchHandler({ APP_URL, fetch }: McpHttpOptions) {
  const { origin } = new URL(APP_URL);

  return async (request: Request): Promise<Response> => {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname !== "/mcp")
      return Response.json({ error: "Not found" }, { status: 404 });
    const from = request.headers.get("origin");
    if (from !== null && from !== origin)
      return Response.json({ error: "Origin rejected" }, { status: 403 });
    // The transport itself answers a body that is not JSON.
    const body = decodeJson(await request.clone().text());
    if (Option.isSome(body) && Array.isArray(body.value))
      return Response.json(
        { error: "JSON-RPC batch requests are not supported." },
        { status: 400 },
      );

    const headers = new Headers({ "content-type": "application/json", origin });
    for (const name of FORWARDED_HEADERS) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    const trace = traceCarrier(request.headers);
    if (trace) headers.set("traceparent", trace.traceparent);
    if (trace?.tracestate) headers.set("tracestate", trace.tracestate);

    const api: ApiAccess = {
      origin,
      headers,
      fetch,
      pinned: {
        tenantId: searchParams.get("tenantId") || undefined,
        workspaceId: searchParams.get("workspaceId") || undefined,
      },
    };
    const discovered = await discoverTools(api);
    if (!discovered.ok)
      return discovered.response.status === 401
        ? Response.json(
            { error: "Authentication required" },
            {
              status: 401,
              headers: {
                "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
              },
            },
          )
        : discovered.response;

    const server = buildServer(api, async () => discovered.tools);
    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(request);
    } finally {
      await server.close();
    }
  };
}
