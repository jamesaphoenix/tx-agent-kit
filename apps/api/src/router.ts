import { createApplication } from "@tx-agent-kit/application";
import { handleMcp } from "@tx-agent-kit/mcp";
import type { AppEnv } from "@tx-agent-kit/runtime";
import { handleOperation } from "./api/handlers";
import { clientIpKey } from "./middleware/client-ip";
import { localIdentity } from "./middleware/local-identity";
import { rateLimit } from "./middleware/rate-limit";
import { withCheckedRequest } from "./middleware/request-check";
import { observeHttp } from "./middleware/telemetry";
import { handleAuth } from "./routes/auth";
import { handleHealth } from "./routes/health";
import { handleOAuthMetadata } from "./routes/oauth-metadata";
import { handlePrivateFeedback } from "./routes/private-feedback";
import { handleSite, isSiteRequest } from "./routes/site";
import { handleStripeWebhook } from "./routes/stripe-webhook";

interface RouteContext {
  readonly env: AppEnv;
  readonly app: ReturnType<typeof createApplication>;
  readonly remoteAddress: string | undefined;
  readonly isToolCall?: boolean;
}

/** Picks the handler for a request. The order matters: the Stripe webhook must skip the rate limit. */
async function route(
  request: Request,
  { env, app, remoteAddress, isToolCall = false }: RouteContext,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/api/billing/webhook" && request.method === "POST")
    return handleStripeWebhook(request, env);
  if (url.pathname.startsWith("/v1/private/feedback/"))
    return handlePrivateFeedback(request, env);
  if (isSiteRequest(url)) return handleSite(request, url, env);

  const caller = clientIpKey(request, env, remoteAddress);
  // An MCP tool calls the API through this router. Its caller has been counted by then.
  const limited = isToolCall ? undefined : await rateLimit(request, env, caller);
  if (limited) return limited;
  if (url.pathname === "/mcp")
    return handleMcp(request, {
      APP_URL: env.APP_URL,
      fetch: (call) =>
        observeHttp(call, env, (traced) =>
          route(traced, { env, app, remoteAddress, isToolCall: true }),
        ),
    });

  return (
    handleOAuthMetadata(request, url, env, app.auth) ??
    handleAuth(request, url, app.auth, caller) ??
    handleOperation(request, app)
  );
}

export interface ApiRequestMeta {
  readonly remoteAddress?: string | undefined;
}

/** Pure Web-standard fetch handler for the Node.js API server. */
export function createApiFetchHandler(
  env: AppEnv,
): (request: Request, meta?: ApiRequestMeta) => Promise<Response> {
  const app = createApplication(env);
  return async (request, { remoteAddress } = {}) => {
    const health = handleHealth(request, env);
    if (health) return localIdentity(health, env);
    const response = await observeHttp(request, env, (traced) =>
      withCheckedRequest(traced, (checked) => route(checked, { env, app, remoteAddress })),
    );
    return localIdentity(response, env);
  };
}
