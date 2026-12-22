import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { traceCarrier } from "@tx-agent-kit/runtime";
import { Option, Schema } from "effect";
import type { PinnedContext } from "./selection";
import { buildServer, discoverCapabilities, resolveFetcher, type McpEnv } from "./server";

const decodeJsonOption = Schema.decodeOption(Schema.fromJsonString(Schema.Json));

const FORWARDED_AUTH_HEADERS = ["authorization", "cookie", "x-api-key"] as const;
export const MAX_MCP_BODY_BYTES = 256 * 1024;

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
