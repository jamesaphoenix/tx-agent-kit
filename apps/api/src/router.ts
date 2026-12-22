import { createApplication } from "@tx-agent-kit/application";
import { createMcpFetchHandler } from "@tx-agent-kit/mcp";
import { traceCarrier } from "@tx-agent-kit/runtime";
import { Context } from "effect";
import { AsyncLocalStorage } from "node:async_hooks";
import { apiWebHandler } from "./api/handlers";
import { RequestApp } from "./api/run-operation";
import { maxBodyBytesForPath, readBoundedWebRequest } from "./middleware/body-limit";
import { clientIpKey } from "./middleware/client-ip";
import { localIdentity } from "./middleware/local-identity";
import { rateLimit } from "./middleware/rate-limit";
import { observeHttp } from "./middleware/telemetry";
import { handleAuth } from "./routes/auth";
import { handleHealth } from "./routes/health";
import { nativeBridge, type NativeBridgeEnv } from "./routes/native-bridge";
import { handleOAuthMetadata } from "./routes/oauth-metadata";
import { handlePrivateFeedback } from "./routes/private-feedback";
import { handleSite, isSiteRequest, redirectOldBlog } from "./routes/site";
import { handleStripeWebhook } from "./routes/stripe-webhook";

export type ApiEnv = NativeBridgeEnv;

export interface ApiRequestMeta {
  readonly remoteAddress?: string | undefined;
  readonly fromMcp?: boolean | undefined;
  readonly resolvedClientIp?: string | undefined;
}

const mcpCallerContext = new AsyncLocalStorage<{
  readonly remoteAddress?: string | undefined;
  readonly resolvedClientIp: string;
}>();

/** Picks the handler for a request. The order matters: the Stripe webhook must skip the rate limit. */
async function route(
  request: Request,
  env: ApiEnv,
  mcpHandler: (request: Request) => Promise<Response>,
  meta?: ApiRequestMeta,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/api/billing/webhook" && request.method === "POST")
    return handleStripeWebhook(request, env);
  if (url.pathname.startsWith("/api/internal/native/"))
    return nativeBridge(request, env);
  if (url.pathname.startsWith("/v1/private/feedback/"))
    return handlePrivateFeedback(request, env);
  const redirect = redirectOldBlog(url);
  if (redirect) return redirect;

  const isMcp = url.pathname === "/mcp" || url.pathname.startsWith("/mcp/");
  if (!isMcp && isSiteRequest(url)) return handleSite(request, url, env);
  // An MCP tool call comes back through this router, already counted against its caller.
  const caller = meta?.resolvedClientIp ?? clientIpKey(request, meta?.remoteAddress);
  const limited =
    isMcp || !meta?.fromMcp ? await rateLimit(request, env, caller) : undefined;
  if (limited) return limited;
  if (isMcp)
    return mcpCallerContext.run(
      { remoteAddress: meta?.remoteAddress, resolvedClientIp: caller },
      () => mcpHandler(request),
    );
  if (!env.AUTH_SECRET)
    return Response.json(
      { error: "Authentication unavailable" },
      { status: 503 },
    );

  // One application per request, shared by auth and every operation.
  const trace = traceCarrier(request.headers);
  const app = createApplication(env, trace ? { trace } : {});
  return (
    handleOAuthMetadata(request, url, env, app.auth) ??
    handleAuth(request, url, app.auth) ??
    apiWebHandler.handler(request, Context.make(RequestApp, app))
  );
}

export interface ApiFetchHandlerOptions {
  readonly createMcpHandler?: typeof createMcpFetchHandler;
}

/** Pure Web-standard fetch handler for the Node.js API server. */
export function createApiFetchHandler(
  env: ApiEnv,
  options?: ApiFetchHandlerOptions,
): (request: Request, meta?: ApiRequestMeta) => Promise<Response> {
  const handleApi = async (
    request: Request,
    meta?: ApiRequestMeta,
  ): Promise<Response> => {
    const health = handleHealth(request, env);
    if (health) return localIdentity(health, env);
    const url = new URL(request.url);
    const bounded = await readBoundedWebRequest(
      request,
      maxBodyBytesForPath(url.pathname),
    );
    if (!bounded.ok) {
      return localIdentity(bounded.response, env);
    }
    const response = await observeHttp(bounded.request, env, (tracedRequest) =>
      route(tracedRequest, env, mcpHandler, meta),
    );
    return localIdentity(response, env);
  };

  const mcpHandler = (options?.createMcpHandler ?? createMcpFetchHandler)({
    APP_URL: env.APP_URL,
    fetch: (req) => {
      const caller = mcpCallerContext.getStore();
      return handleApi(req, {
        remoteAddress: caller?.remoteAddress,
        resolvedClientIp: caller?.resolvedClientIp,
        fromMcp: true,
      });
    },
  });

  return handleApi;
}
