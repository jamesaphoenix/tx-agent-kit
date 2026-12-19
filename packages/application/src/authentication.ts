import type { GenericEndpointContext } from "@better-auth/core";
import { getOAuthProviderApi } from "@better-auth/oauth-provider";
import {
  attempt,
  type Actor,
  type DomainError,
  type EdgeEnv,
} from "@tx-agent-kit/runtime";
import { Context, Effect, Layer } from "effect";
import { oauthOptions, type Auth } from "./auth";

export class AuthService extends Context.Service<
  AuthService,
  {
    readonly authenticate: (
      headers: Headers,
    ) => Effect.Effect<Actor | undefined, DomainError>;
  }
>()("@tx-agent-kit/application/authentication/AuthService") {}
export const authenticationLayer = (
  auth: Auth,
  env: Pick<EdgeEnv, "APP_URL">,
) =>
  Layer.succeed(AuthService, {
    authenticate: (headers) =>
      Effect.gen(function* () {
        const result = yield* attempt(() => auth.api.getSession({ headers }));
        if (result) return { userId: result.user.id, headers };
        const token =
          headers.get("authorization")?.replace(/^Bearer /i, "") ??
          headers.get("x-api-key");
        if (!token) return undefined;
        if (token.startsWith("org_")) {
          const verified = yield* attempt(() =>
            auth.api.verifyApiKey({
              body: { key: token, configId: "organization" },
            }),
          );
          if (
            !verified.valid ||
            !verified.key ||
            typeof verified.key.metadata?.createdBy !== "string"
          )
            return undefined;
          return {
            userId: verified.key.metadata.createdBy,
            keyTenantId: verified.key.referenceId,
            permissions: verified.key.permissions?.api ?? [],
            credential: "key" as const,
            headers,
          };
        }
        return yield* Effect.gen(function* () {
          const context = {
            context: yield* attempt(() => auth.$context),
            headers,
            path: "/oauth2/introspect",
          } as GenericEndpointContext;
          const claims = yield* attempt(() =>
            getOAuthProviderApi(
              context,
              oauthOptions(env.APP_URL),
            ).requireActiveAccessToken(token),
          );
          if (
            typeof claims.sub !== "string" ||
            !claims.aud ||
            !(Array.isArray(claims.aud) ? claims.aud : [claims.aud]).some(
              (audience) =>
                audience === env.APP_URL + "/api" ||
                audience === env.APP_URL + "/mcp",
            )
          )
            return undefined;
          return {
            userId: claims.sub,
            headers,
            credential: "oauth" as const,
            permissions: String(claims.scope ?? "").split(" "),
          };
        }).pipe(Effect.catch(() => Effect.succeed(undefined)));
      }),
  });
