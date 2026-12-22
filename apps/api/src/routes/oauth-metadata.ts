import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { operations, type createApplication } from "@tx-agent-kit/application";
import type { AppEnv } from "@tx-agent-kit/runtime";

/** The /.well-known documents that tell OAuth and MCP clients how to sign in. */
export function handleOAuthMetadata(
  request: Request,
  url: URL,
  env: Pick<AppEnv, "APP_URL">,
  auth: ReturnType<typeof createApplication>["auth"],
) {
  if (
    url.pathname === "/.well-known/oauth-authorization-server" ||
    url.pathname === "/.well-known/oauth-authorization-server/api/auth"
  )
    return oauthProviderAuthServerMetadata(auth)(request);
  if (url.pathname === "/.well-known/openid-configuration")
    return oauthProviderOpenIdConfigMetadata(auth)(request);
  if (
    url.pathname === "/.well-known/oauth-protected-resource" ||
    url.pathname === "/.well-known/oauth-protected-resource/mcp"
  )
    return Response.json({
      resource: env.APP_URL + "/mcp",
      authorization_servers: [env.APP_URL + "/api/auth"],
      scopes_supported: [
        "api:read",
        "api:write",
        ...operations
          .filter((operation) => !operation.protocol)
          .map((operation) => `op:${operation.id}`),
      ],
    });
  return undefined;
}
