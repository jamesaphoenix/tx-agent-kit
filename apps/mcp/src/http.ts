import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { traceCarrier } from "@tx-agent-kit/runtime";
import { failureResponse } from "@tx-agent-kit/runtime/errors";
import { Option, Schema } from "effect";
import { buildServer, discoverTools, type ApiAccess } from "./server";

const decodeJson = Schema.decodeOption(Schema.fromJsonString(Schema.Json));

const FORWARDED_HEADERS = ["authorization", "cookie", "x-api-key"];

export interface McpHttpOptions {
  readonly APP_URL: string;
  /** Sends a request to the API. */
  readonly fetch: ApiAccess["fetch"];
}

/**
 * Answers MCP over HTTP. `?tenantId=` and `?workspaceId=` hold the calls of a connection to one
 * organization and workspace.
 */
export async function handleMcp(
  request: Request,
  { APP_URL, fetch }: McpHttpOptions,
): Promise<Response> {
  const { origin } = new URL(APP_URL);
  const from = request.headers.get("origin");
  if (from !== null && from !== origin)
    return failureResponse("forbidden", "MCP does not answer other websites.");
  // The transport itself answers a body that is not JSON.
  const body = decodeJson(await request.clone().text());
  if (Option.isSome(body) && Array.isArray(body.value))
    return failureResponse("invalid", "JSON-RPC batch requests are not supported.");

  const headers = new Headers({ "content-type": "application/json", origin });
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const trace = traceCarrier(request.headers);
  if (trace) headers.set("traceparent", trace.traceparent);
  if (trace?.tracestate) headers.set("tracestate", trace.tracestate);

  const { searchParams } = new URL(request.url);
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
  if (!discovered.ok) {
    const { response } = discovered;
    if (response.status === 401)
      response.headers.set(
        "WWW-Authenticate",
        `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
      );
    return response;
  }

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
}
