import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  CapabilitySchema,
  deriveMcpTools,
  requestTarget,
  type CapabilityRecord,
  type McpToolDefinition,
} from "@tx-agent-kit/application/api";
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

export interface McpEnv {
  readonly APP_URL: string;
  readonly API_URL?: string;
  readonly AUTH_TOKEN?: string;
  readonly API_KEY?: string;
  readonly TENANT_ID?: string;
  readonly WORKSPACE_ID?: string;
  readonly fetch?: (request: Request) => Promise<Response>;
}

const mcpError = (message: string, status = 400) => ({
  content: [
    {
      type: "text" as const,
      text: JSON.stringify({ status, error: message }),
    },
  ],
  isError: true,
});

export function resolveFetcher(env: McpEnv): (request: Request) => Promise<Response> {
  return env.fetch ?? ((request: Request) => globalThis.fetch(request));
}

function filterAvailableTools(
  capabilities: readonly CapabilityRecord[],
  pinned: PinnedContext,
): readonly McpToolDefinition[] {
  return tools.filter(
    (tool) =>
      isToolAllowed(tool, pinned) &&
      capabilities.some(
        (capability) =>
          capability.id === tool.operation &&
          capability.surfaces.includes("mcp"),
      ),
  );
}

export async function discoverCapabilities(options: {
  readonly apiOrigin: string;
  readonly headers: Headers;
  readonly pinned: PinnedContext;
  readonly apiFetch: (request: Request) => Promise<Response>;
}): Promise<
  | { readonly ok: true; readonly tools: readonly McpToolDefinition[] }
  | { readonly ok: false; readonly response: Response }
> {
  const capabilitiesUrl = new URL("/api/capabilities", options.apiOrigin);
  if (options.pinned.tenantId) {
    capabilitiesUrl.searchParams.set("tenantId", options.pinned.tenantId);
  }
  if (options.pinned.workspaceId) {
    capabilitiesUrl.searchParams.set("workspaceId", options.pinned.workspaceId);
  }

  const discovery = await options.apiFetch(
    new Request(capabilitiesUrl, {
      headers: options.headers,
      signal: AbortSignal.timeout(UPSTREAM_FETCH_TIMEOUT_MS),
    }),
  );
  if (!discovery.ok) {
    return { ok: false, response: discovery };
  }
  const capabilities = decodeCapabilities(await discovery.text());
  if (Option.isNone(capabilities)) {
    return {
      ok: false,
      response: Response.json(
        { error: "Capability discovery returned an invalid response" },
        { status: 502 },
      ),
    };
  }
  return {
    ok: true,
    tools: filterAvailableTools(capabilities.value, options.pinned),
  };
}

async function executeToolCall(options: {
  readonly name: string;
  readonly toolArguments: Option.Option<typeof ToolArguments.Type>;
  readonly available: readonly McpToolDefinition[];
  readonly pinned: PinnedContext;
  readonly apiOrigin: string;
  readonly headers: Headers;
  readonly apiFetch: (request: Request) => Promise<Response>;
}) {
  const tool = options.available.find((item) => item.name === options.name);
  if (!tool) throw new Error("Unknown tool");
  if (!isToolAllowed(tool, options.pinned)) {
    return mcpError("Tool is not allowed for the selected MCP context.", 403);
  }
  if (Option.isNone(options.toolArguments)) {
    return mcpError("Tool argument body must be a plain JSON object.");
  }
  const input = applySelection(tool, options.toolArguments.value, options.pinned);
  if (!input) return mcpError("Arguments do not match the selected MCP context.");

  const target = requestTarget(options.apiOrigin, tool, input.args);
  if (Result.isFailure(target)) return mcpError(target.failure.message);

  const response = await options.apiFetch(
    new Request(target.success.url, {
      method: tool.method,
      headers: options.headers,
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

export function buildServer(options: {
  readonly loadAvailable: () => Promise<readonly McpToolDefinition[]>;
  readonly pinned: PinnedContext;
  readonly apiOrigin: string;
  readonly headers: Headers;
  readonly apiFetch: (request: Request) => Promise<Response>;
}): Server {
  const server = new Server(
    { name: "tx-agent-kit", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const available = await options.loadAvailable();
    return {
      tools: available.map((tool) => ({
        name: tool.name,
        description: tool.description,
        annotations: tool.annotations,
        inputSchema: { ...tool.inputSchema, type: "object" as const },
      })),
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const available = await options.loadAvailable();
    return executeToolCall({
      name: params.name,
      toolArguments: decodeArguments(params.arguments ?? {}),
      available,
      pinned: options.pinned,
      apiOrigin: options.apiOrigin,
      headers: options.headers,
      apiFetch: options.apiFetch,
    });
  });

  return server;
}
