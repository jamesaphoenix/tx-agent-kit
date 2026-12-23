import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  CapabilitySchema,
  deriveMcpTools,
  requestTarget,
  type McpToolDefinition,
} from "@tx-agent-kit/application/api";
import { project } from "@tx-agent-kit/config";
import { Option, Result, Schema } from "effect";
import {
  ToolArguments,
  applySelection,
  isToolAllowed,
  type PinnedContext,
} from "./selection";

// Derived from the operation catalog once at startup.
const tools = deriveMcpTools();

const decodeCapabilities = Schema.decodeOption(
  Schema.fromJsonString(Schema.Array(CapabilitySchema)),
);
const decodeArguments = Schema.decodeUnknownOption(ToolArguments);

const UPSTREAM_FETCH_TIMEOUT_MS = 30_000;

/** How the tools reach the API, as whom, and what they are held to. */
export interface ApiAccess {
  readonly origin: string;
  readonly headers: Headers;
  readonly fetch: (request: Request) => Promise<Response>;
  readonly pinned: PinnedContext;
}

const mcpError = (error: string) => ({
  content: [
    { type: "text" as const, text: JSON.stringify({ status: 400, error }) },
  ],
  isError: true,
});

/** Asks the API which tools the caller may use. A response is its refusal. */
export async function discoverTools({
  origin,
  headers,
  fetch,
  pinned,
}: ApiAccess): Promise<
  | { readonly ok: true; readonly tools: readonly McpToolDefinition[] }
  | { readonly ok: false; readonly response: Response }
> {
  const url = new URL("/api/capabilities", origin);
  if (pinned.tenantId) url.searchParams.set("tenantId", pinned.tenantId);
  if (pinned.workspaceId)
    url.searchParams.set("workspaceId", pinned.workspaceId);

  const response = await fetch(
    new Request(url, {
      headers,
      signal: AbortSignal.timeout(UPSTREAM_FETCH_TIMEOUT_MS),
    }),
  );
  if (!response.ok) return { ok: false, response };
  const capabilities = decodeCapabilities(await response.text());
  if (Option.isNone(capabilities))
    return {
      ok: false,
      response: Response.json(
        { error: "Capability discovery returned an invalid response" },
        { status: 502 },
      ),
    };
  const allowed = new Set(
    capabilities.value
      .filter(({ surfaces }) => surfaces.includes("mcp"))
      .map(({ id }) => id),
  );
  return {
    ok: true,
    tools: tools.filter(
      (tool) => allowed.has(tool.operation) && isToolAllowed(tool, pinned),
    ),
  };
}

async function callTool(
  { origin, headers, fetch, pinned }: ApiAccess,
  tool: McpToolDefinition | undefined,
  toolArguments: Option.Option<typeof ToolArguments.Type>,
) {
  if (!tool) throw new Error("Unknown tool");
  if (Option.isNone(toolArguments))
    return mcpError("Tool argument body must be a plain JSON object.");
  const unknown = Object.keys(toolArguments.value).filter(
    (name) => !Object.hasOwn(tool.inputSchema.properties, name),
  );
  if (unknown.length > 0)
    return mcpError(`This tool has no argument ${unknown.join(", ")}.`);
  const input = applySelection(tool, toolArguments.value, pinned);
  if (!input) return mcpError("Arguments do not match the selected MCP context.");
  const target = requestTarget(origin, tool, input.args);
  if (Result.isFailure(target)) return mcpError(target.failure.message);

  const response = await fetch(
    new Request(target.success.url, {
      method: tool.method,
      headers,
      signal: AbortSignal.timeout(UPSTREAM_FETCH_TIMEOUT_MS),
      ...(["GET", "DELETE"].includes(tool.method)
        ? {}
        : { body: JSON.stringify(input.body) }),
    }),
  );
  return {
    content: [{ type: "text" as const, text: await response.text() }],
    isError: !response.ok,
  };
}

/** An MCP server that offers the given tools and runs them through the API. */
export function buildServer(
  api: ApiAccess,
  loadTools: () => Promise<readonly McpToolDefinition[]>,
): Server {
  const server = new Server(
    { name: project.slug, version: "0.1.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: (await loadTools()).map((tool) => ({
      name: tool.name,
      description: tool.description,
      annotations: tool.annotations,
      inputSchema: { ...tool.inputSchema, type: "object" as const },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const available = await loadTools();
    return callTool(
      api,
      available.find(({ name }) => name === params.name),
      decodeArguments(params.arguments ?? {}),
    );
  });

  return server;
}
