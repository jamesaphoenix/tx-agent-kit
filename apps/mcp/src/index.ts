import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { Option, Schema } from "effect";
import {
  CapabilitySchema,
  deriveMcpTools,
  type CapabilityRecord,
  type McpToolDefinition,
} from "@tx-agent-kit/application/api";
import { traceCarrier } from "@tx-agent-kit/runtime";
import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from "node:http";
import { resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { pathToFileURL } from "node:url";

// Derive MCP tools dynamically from EdgeApi + operationCatalog once at startup.
const tools = deriveMcpTools();

const decodeJsonOption = Schema.decodeOption(Schema.fromJsonString(Schema.Json));
const decodeCapabilities = Schema.decodeOption(
  Schema.fromJsonString(Schema.Array(CapabilitySchema)),
);

const decodeToolArguments = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Json),
);

const FORWARDED_AUTH_HEADERS = ["authorization", "cookie", "x-api-key"] as const;
const MAX_MCP_BODY_BYTES = 256 * 1024;
const UPSTREAM_FETCH_TIMEOUT_MS = 30_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;
const INVALID_HOST_CHARS = /[\s/\\@?#]/;

function isInvalidHostHeader(host: string): boolean {
  if (host.length === 0 || INVALID_HOST_CHARS.test(host)) return true;
  for (let i = 0; i < host.length; i++) {
    const code = host.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export interface McpEnv {
  readonly APP_URL: string;
  readonly API_URL?: string;
  readonly AUTH_TOKEN?: string;
  readonly API_KEY?: string;
  readonly TENANT_ID?: string;
  readonly WORKSPACE_ID?: string;
  readonly fetch?: (request: Request) => Promise<Response>;
}

interface PinnedContext {
  readonly tenantId?: string;
  readonly workspaceId?: string;
  readonly operatorPinnedTenant?: boolean;
}

const WORKSPACE_BY_ID_PATH_RE = /\/workspaces\/\{id\}(?:\/|$)/;

const isWorkspaceByIdTool = (tool: McpToolDefinition): boolean =>
  WORKSPACE_BY_ID_PATH_RE.test(tool.path);

const isTenantScopedTool = (tool: McpToolDefinition): boolean =>
  tool.path.includes("{tenantId}") || inputSchemaHasProperty(tool, "tenantId");

const isToolAllowedForPinnedContext = (
  tool: McpToolDefinition,
  pinned: PinnedContext,
): boolean => {
  if (pinned.operatorPinnedTenant && !isTenantScopedTool(tool)) {
    return false;
  }
  if (pinned.workspaceId && tool.name === "workspace_createWorkspace") {
    return false;
  }
  return true;
};

export const isSafePathSegment = (value: string): boolean => {
  if (value.length === 0 || value === "." || value === "..") return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (
      code <= 0x1f ||
      code === 0x7f ||
      (code >= 0xd800 && code <= 0xdfff) ||
      value[i] === "/" ||
      value[i] === "\\" ||
      value[i] === "%"
    ) {
      return false;
    }
  }
  return true;
};

type ToolArgValue =
  | object
  | string
  | number
  | boolean
  | null
  | undefined;

const isPlainObject = (
  value: ToolArgValue,
): value is Record<string, ToolArgValue> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto: object | null = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const bodySchemaHasProperty = (
  tool: McpToolDefinition,
  key: string,
): boolean => {
  const bodySchema = tool.inputSchema.properties.body;
  if (!bodySchema || typeof bodySchema !== "object") return false;
  const props = bodySchema.properties;
  return (
    props !== null &&
    props !== undefined &&
    typeof props === "object" &&
    !Array.isArray(props) &&
    Object.hasOwn(props, key)
  );
};

const inputSchemaHasProperty = (
  tool: McpToolDefinition,
  key: string,
): boolean =>
  tool.inputSchema.properties !== null &&
  tool.inputSchema.properties !== undefined &&
  Object.hasOwn(tool.inputSchema.properties, key);

const mcpError = (message: string, status = 400) => ({
  content: [
    {
      type: "text" as const,
      text: JSON.stringify({ status, error: message }),
    },
  ],
  isError: true,
});

function resolveFetcher(env: McpEnv): (request: Request) => Promise<Response> {
  return env.fetch ?? ((request: Request) => globalThis.fetch(request));
}

function filterAvailableTools(
  capabilities: readonly CapabilityRecord[],
  pinned: PinnedContext,
): readonly McpToolDefinition[] {
  return tools.filter(
    (tool) =>
      isToolAllowedForPinnedContext(tool, pinned) &&
      capabilities.some(
        (capability) =>
          capability.id === tool.operation &&
          capability.surfaces.includes("mcp"),
      ),
  );
}

async function discoverCapabilities(options: {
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
  readonly rawArguments: Record<string, ToolArgValue> | undefined;
  readonly available: readonly McpToolDefinition[];
  readonly pinned: PinnedContext;
  readonly apiOrigin: string;
  readonly headers: Headers;
  readonly apiFetch: (request: Request) => Promise<Response>;
}) {
  const tool = options.available.find((item) => item.name === options.name);
  if (!tool) throw new Error("Unknown tool");
  if (!isToolAllowedForPinnedContext(tool, options.pinned)) {
    return mcpError("Tool is not allowed for the selected MCP context.", 403);
  }

  const args: Record<string, ToolArgValue> = {
    ...options.rawArguments,
  };
  const rawBody = args.body;
  if (rawBody !== undefined && !isPlainObject(rawBody)) {
    return mcpError("Tool argument body must be a plain JSON object.", 400);
  }
  let bodyEntries: Map<string, ToolArgValue> | undefined =
    rawBody !== undefined ? new Map(Object.entries(rawBody)) : undefined;

  for (const key of ["tenantId", "workspaceId"] as const) {
    const selected = options.pinned[key];
    if (!selected) continue;
    if (args[key] !== undefined && args[key] !== selected) {
      return mcpError("Arguments do not match the selected MCP context.", 400);
    }
    if (
      (tool.path.includes(`{${key}}`) || inputSchemaHasProperty(tool, key)) &&
      args[key] === undefined
    ) {
      args[key] = selected;
    }
    if (bodyEntries !== undefined) {
      if (
        bodyEntries.has(key) &&
        bodyEntries.get(key) !== undefined &&
        bodyEntries.get(key) !== selected
      ) {
        return mcpError(
          "Arguments do not match the selected MCP context.",
          400,
        );
      }
      if (
        bodyEntries.get(key) === undefined &&
        bodySchemaHasProperty(tool, key)
      ) {
        bodyEntries.set(key, selected);
      }
    } else if (bodySchemaHasProperty(tool, key)) {
      bodyEntries = new Map([[key, selected]]);
    }
  }
  if (options.pinned.workspaceId && isWorkspaceByIdTool(tool)) {
    const selectedWorkspaceId = options.pinned.workspaceId;
    if (args.id !== undefined && args.id !== selectedWorkspaceId) {
      return mcpError("Arguments do not match the selected MCP context.", 400);
    }
    if (args.id === undefined) {
      args.id = selectedWorkspaceId;
    }
  }
  if (bodyEntries !== undefined) {
    args.body = Object.fromEntries(bodyEntries);
  }

  let pathError: string | undefined;
  const path = tool.path.replace(/\{([^}]+)\}/g, (_, key: string) => {
    const rawValue = args[key];
    if (typeof rawValue !== "string") {
      pathError ??= `Missing parameter ${key}`;
      return "";
    }
    if (!isSafePathSegment(rawValue)) {
      pathError ??= `Invalid path parameter ${key}`;
      return "";
    }
    try {
      return encodeURIComponent(rawValue);
    } catch {
      pathError ??= `Invalid path parameter ${key}`;
      return "";
    }
  });
  if (pathError) return mcpError(pathError, 400);

  let target: URL;
  try {
    target = new URL(path, options.apiOrigin);
  } catch {
    return mcpError("Invalid request target", 400);
  }
  if (target.origin !== options.apiOrigin || target.pathname !== path) {
    return mcpError("Path normalization rejected", 400);
  }
  if (tool.method === "GET") {
    for (const [key, value] of Object.entries(args)) {
      if (!tool.path.includes(`{${key}}`) && value !== undefined) {
        target.searchParams.set(key, String(value));
      }
    }
  }

  const response = await options.apiFetch(
    new Request(target, {
      method: tool.method,
      headers: options.headers,
      signal: AbortSignal.timeout(UPSTREAM_FETCH_TIMEOUT_MS),
      ...(["GET", "DELETE"].includes(tool.method)
        ? {}
        : { body: JSON.stringify(args.body ?? {}) }),
    }),
  );
  return {
    content: [{ type: "text" as const, text: await response.text() }],
    isError: !response.ok,
  };
}

function buildServer(options: {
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
      rawArguments: Option.getOrUndefined(
        decodeToolArguments(params.arguments),
      ),
      available,
      pinned: options.pinned,
      apiOrigin: options.apiOrigin,
      headers: options.headers,
      apiFetch: options.apiFetch,
    });
  });

  return server;
}

function resolvePinnedParam(
  pinnedValue: string | undefined,
  queryValues: readonly string[],
  label: string,
):
  | { readonly ok: true; readonly value: string | undefined }
  | { readonly ok: false; readonly response: Response } {
  if (pinnedValue) {
    for (const candidate of queryValues) {
      if (candidate !== pinnedValue) {
        return {
          ok: false,
          response: Response.json(
            { error: `Requested ${label} does not match pinned MCP context.` },
            { status: 403 },
          ),
        };
      }
    }
    return { ok: true, value: pinnedValue };
  }
  const first = queryValues[0];
  return { ok: true, value: first && first.length > 0 ? first : undefined };
}

async function readBoundedWebRequest(
  request: Request,
  maxBytes: number,
): Promise<
  | { readonly ok: true; readonly request: Request; readonly bodyText?: string }
  | { readonly ok: false; readonly response: Response }
> {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD") {
    return { ok: true, request };
  }
  const rawLength = request.headers.get("content-length")?.trim();
  if (rawLength !== undefined) {
    if (!/^\d+$/.test(rawLength)) {
      await request.body?.cancel().catch(() => {});
      return {
        ok: false,
        response: Response.json(
          { error: "Invalid Content-Length header" },
          { status: 400 },
        ),
      };
    }
    if (Number(rawLength) > maxBytes) {
      await request.body?.cancel().catch(() => {});
      return {
        ok: false,
        response: Response.json(
          { error: "Payload Too Large" },
          { status: 413 },
        ),
      };
    }
  }
  if (request.body === null) {
    return { ok: true, request };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let streamDone = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        streamDone = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        return {
          ok: false,
          response: Response.json(
            { error: "Payload Too Large" },
            { status: 413 },
          ),
        };
      }
      chunks.push(value);
    }
  } finally {
    if (!streamDone) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }
  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const bodyText = totalBytes > 0 ? new TextDecoder().decode(body) : "";
  return {
    ok: true,
    bodyText,
    request: new Request(request.url, {
      method: request.method,
      headers: request.headers,
      ...(totalBytes > 0 ? { body } : {}),
    }),
  };
}

/** Pure Web-standard Streamable HTTP MCP handler for Node.js. */
export function createMcpFetchHandler(
  env: McpEnv,
): (request: Request) => Promise<Response> {
  const appOrigin = new URL(env.APP_URL).origin;
  const apiOrigin = new URL(env.API_URL ?? env.APP_URL).origin;
  const apiFetch = resolveFetcher(env);

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname !== "/mcp") {
      await request.body?.cancel().catch(() => {});
      return Response.json({ error: "Not found" }, { status: 404 });
    }

    const origin = request.headers.get("origin");
    if (origin !== null && origin !== appOrigin) {
      await request.body?.cancel().catch(() => {});
      return Response.json({ error: "Origin rejected" }, { status: 403 });
    }

    const selection = url.searchParams;
    const resolvedTenant = resolvePinnedParam(
      env.TENANT_ID,
      selection.getAll("tenantId"),
      "tenantId",
    );
    if (!resolvedTenant.ok) {
      await request.body?.cancel().catch(() => {});
      return resolvedTenant.response;
    }
    const resolvedWorkspace = resolvePinnedParam(
      env.WORKSPACE_ID,
      selection.getAll("workspaceId"),
      "workspaceId",
    );
    if (!resolvedWorkspace.ok) {
      await request.body?.cancel().catch(() => {});
      return resolvedWorkspace.response;
    }

    const bounded = await readBoundedWebRequest(request, MAX_MCP_BODY_BYTES);
    if (!bounded.ok) {
      return bounded.response;
    }

    let requestForTransport = bounded.request;
    if (
      bounded.request.method.toUpperCase() === "POST" &&
      bounded.bodyText !== undefined
    ) {
      // Invalid JSON falls through to the MCP transport for a clean JSON-RPC parse error.
      const parsed = decodeJsonOption(bounded.bodyText);
      if (Option.isSome(parsed)) {
        if (Array.isArray(parsed.value)) {
          return Response.json(
            { error: "JSON-RPC batch requests are not supported." },
            { status: 400 },
          );
        }
        requestForTransport = new Request(bounded.request.url, {
          method: bounded.request.method,
          headers: bounded.request.headers,
          body: bounded.bodyText,
        });
      }
    }

    const headers = new Headers({
      "Content-Type": "application/json",
      Origin: appOrigin,
    });
    for (const key of FORWARDED_AUTH_HEADERS) {
      const value = requestForTransport.headers.get(key);
      if (value) headers.set(key, value);
    }
    const trace = traceCarrier(requestForTransport.headers);
    if (trace) {
      headers.set("traceparent", trace.traceparent);
      if (trace.tracestate) headers.set("tracestate", trace.tracestate);
    }

    const pinned: PinnedContext = {
      ...(resolvedTenant.value ? { tenantId: resolvedTenant.value } : {}),
      ...(resolvedWorkspace.value
        ? { workspaceId: resolvedWorkspace.value }
        : {}),
      ...(env.TENANT_ID ? { operatorPinnedTenant: true } : {}),
    };

    // Single authenticated capability discovery replaces any redundant /api/identity pre-flight.
    const discovered = await discoverCapabilities({
      apiOrigin,
      headers,
      pinned,
      apiFetch,
    });
    if (!discovered.ok) {
      if (discovered.response.status === 401) {
        await discovered.response.body?.cancel().catch(() => {});
        return Response.json(
          { error: "Authentication required" },
          {
            status: 401,
            headers: {
              "WWW-Authenticate": `Bearer resource_metadata="${appOrigin}/.well-known/oauth-protected-resource/mcp"`,
            },
          },
        );
      }
      return new Response(await discovered.response.text(), {
        status: discovered.response.status,
        headers: { "content-type": "application/json" },
      });
    }

    const available = discovered.tools;
    const server = buildServer({
      loadAvailable: async () => available,
      pinned,
      apiOrigin,
      headers,
      apiFetch,
    });

    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(requestForTransport);
    } finally {
      void server.close().catch(() => {});
    }
  };
}

type NodeRequestConversion =
  | { readonly ok: true; readonly request: Request }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string };

function readBoundedNodeBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<
  | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string }
> {
  return new Promise((resolveBody) => {
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (
      result:
        | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer> }
        | {
            readonly ok: false;
            readonly status: 400 | 413;
            readonly error: string;
          },
    ) => {
      if (settled) return;
      settled = true;
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("close", onClose);
      resolveBody(result);
    };

    const onData = (chunk: Buffer | string) => {
      const bytes =
        typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += bytes.byteLength;
      if (totalBytes > maxBytes) {
        req.pause();
        finish({ ok: false, status: 413, error: "Payload Too Large" });
        return;
      }
      chunks.push(bytes);
    };

    const onEnd = () => {
      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      finish({ ok: true, bytes: combined });
    };

    const onError = () => {
      finish({ ok: false, status: 400, error: "Request body error" });
    };

    const onClose = () => {
      if (!req.complete) {
        finish({ ok: false, status: 400, error: "Request body aborted" });
      }
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("close", onClose);
  });
}

async function nodeRequestToWebRequest(
  req: IncomingMessage,
  fallbackOrigin: string,
  maxBodyBytes: number,
): Promise<NodeRequestConversion> {
  const rawUrl = req.url ?? "/";
  if (
    !rawUrl.startsWith("/") ||
    rawUrl.startsWith("//") ||
    rawUrl.startsWith("/\\")
  ) {
    return { ok: false, status: 400, error: "Invalid request target" };
  }

  const rawHost = req.headers.host;
  if (rawHost !== undefined && isInvalidHostHeader(rawHost)) {
    return { ok: false, status: 400, error: "Invalid Host header" };
  }

  let url: URL;
  try {
    const origin = rawHost !== undefined ? `http://${rawHost}` : fallbackOrigin;
    const expectedOrigin = new URL(origin).origin;
    url = new URL(rawUrl, origin);
    if (url.origin !== expectedOrigin) {
      return { ok: false, status: 400, error: "Invalid request target" };
    }
  } catch {
    return { ok: false, status: 400, error: "Invalid Host header" };
  }

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      headers.set(key, value.join(key.toLowerCase() === "cookie" ? "; " : ", "));
    } else {
      headers.set(key, value);
    }
  }

  const method = (req.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") {
    return { ok: true, request: new Request(url, { method, headers }) };
  }

  const rawLength = req.headers["content-length"];
  const lengthHeader = Array.isArray(rawLength) ? rawLength[0] : rawLength;
  if (lengthHeader !== undefined) {
    const trimmed = lengthHeader.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, status: 400, error: "Invalid Content-Length header" };
    }
    if (Number(trimmed) > maxBodyBytes) {
      return { ok: false, status: 413, error: "Payload Too Large" };
    }
  }

  const bodyResult = await readBoundedNodeBody(req, maxBodyBytes);
  if (!bodyResult.ok) {
    return bodyResult;
  }

  return {
    ok: true,
    request: new Request(url, {
      method,
      headers,
      ...(bodyResult.bytes.byteLength > 0 ? { body: bodyResult.bytes } : {}),
    }),
  };
}

function waitForDrainOrClose(res: ServerResponse): Promise<boolean> {
  if (res.destroyed || res.writableEnded) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolveWait) => {
    const cleanup = () => {
      res.off("drain", onDrain);
      res.off("close", onStop);
      res.off("error", onStop);
    };
    const onDrain = () => {
      cleanup();
      resolveWait(true);
    };
    const onStop = () => {
      cleanup();
      resolveWait(false);
    };
    res.once("drain", onDrain);
    res.once("close", onStop);
    res.once("error", onStop);
  });
}

async function writeWebResponseToNode(
  response: Response,
  res: ServerResponse,
  method: string,
): Promise<void> {
  if (res.headersSent || res.destroyed || res.writableEnded) {
    await response.body?.cancel().catch(() => {});
    return;
  }
  res.statusCode = response.status;
  if (response.statusText) {
    res.statusMessage = response.statusText;
  }
  const setCookies = response.headers.getSetCookie();
  for (const [key, value] of response.headers.entries()) {
    if (key.toLowerCase() === "set-cookie") continue;
    res.setHeader(key, value);
  }
  if (setCookies.length > 0) {
    res.setHeader("set-cookie", setCookies);
  }
  if (method === "HEAD" || response.body === null) {
    if (response.body !== null) {
      await response.body.cancel().catch(() => {});
    }
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
    return;
  }
  const reader = response.body.getReader();
  let streamDone = false;
  try {
    while (true) {
      if (res.destroyed || res.writableEnded) {
        break;
      }
      const { done, value } = await reader.read();
      if (done) {
        streamDone = true;
        break;
      }
      if (res.destroyed || res.writableEnded) {
        break;
      }
      if (value && value.byteLength > 0 && !res.write(value)) {
        const canContinue = await waitForDrainOrClose(res);
        if (!canContinue) {
          break;
        }
      }
    }
  } finally {
    if (!streamDone) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  }
}

export interface McpHttpServerHandle {
  readonly server: HttpServer;
  readonly port: number;
  readonly host: string;
  readonly url: string;
  readonly close: () => Promise<void>;
}

function shutdownTimeoutMs(): number {
  const raw = Number(
    process.env.TX_CLI_SHUTDOWN_TIMEOUT_MS ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
  );
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_SHUTDOWN_TIMEOUT_MS;
}

/** Start the Streamable HTTP MCP server on Node's `node:http`. Pass `port: 0` for tests. */
export async function startMcpHttpServer(
  env: McpEnv,
  options?: { readonly port?: number; readonly host?: string },
): Promise<McpHttpServerHandle> {
  const host = options?.host ?? "127.0.0.1";
  const requestedPort = options?.port ?? 4001;
  let boundOrigin = `http://${host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host}:${requestedPort}`;
  const handler = createMcpFetchHandler(env);

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const converted = await nodeRequestToWebRequest(
          req,
          boundOrigin,
          MAX_MCP_BODY_BYTES,
        );
        if (!converted.ok) {
          if (converted.status === 413) {
            req.pause();
          }
          if (!res.headersSent) {
            res.writeHead(converted.status, {
              "content-type": "application/json",
              ...(converted.status === 413 ? { connection: "close" } : {}),
            });
          }
          if (!res.writableEnded && !res.destroyed) {
            res.end(JSON.stringify({ error: converted.error }), () => {
              if (converted.status === 413) {
                req.socket?.end();
                const timer = setTimeout(() => {
                  req.destroy();
                }, 50);
                timer.unref?.();
              }
            });
          } else if (converted.status === 413) {
            req.destroy();
          }
          return;
        }
        const webResponse = await handler(converted.request);
        await writeWebResponseToNode(
          webResponse,
          res,
          (req.method ?? "GET").toUpperCase(),
        );
      } catch (error) {
        console.error("Unhandled MCP HTTP server error", error);
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "application/json" });
        }
        if (!res.writableEnded && !res.destroyed) {
          res.end(JSON.stringify({ error: "MCP request failed" }));
        }
      }
    })();
  });
  server.headersTimeout = 15_000;
  server.requestTimeout = 60_000;
  server.keepAliveTimeout = 65_000;

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(requestedPort, host, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const address = server.address();
  const port =
    typeof address === "object" && address !== null ? address.port : requestedPort;
  const connectHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  boundOrigin = `http://${connectHost}:${port}`;

  let closePromise: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    const timeoutMs = shutdownTimeoutMs();
    closePromise = new Promise<void>((resolveClose, rejectClose) => {
      const forceTimer = setTimeout(() => {
        server.closeAllConnections?.();
      }, timeoutMs);
      forceTimer.unref?.();
      server.close((error) => {
        clearTimeout(forceTimer);
        if (error) rejectClose(error);
        else resolveClose();
      });
      server.closeIdleConnections?.();
    });
    return closePromise;
  };

  return {
    server,
    port,
    host,
    url: boundOrigin,
    close,
  };
}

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

export default {
  createMcpFetchHandler,
  startMcpHttpServer,
  startMcpStdioServer,
};
