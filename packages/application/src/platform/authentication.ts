import {
  attempt,
  failure,
  type Actor,
  type DomainError,
  type AppEnv,
} from "@tx-agent-kit/runtime";
import { Context, Effect, Layer } from "effect";
import type { Auth } from "./auth";
import { callAuth } from "./auth-call";

export class AuthService extends Context.Service<
  AuthService,
  {
    readonly authenticate: (
      headers: Headers,
    ) => Effect.Effect<Actor | undefined, DomainError>;
  }
>()("@tx-agent-kit/application/platform/authentication/AuthService") {}
type AuthEnv = Pick<AppEnv, "APP_URL" | "API_KEY_RATE_LIMITER">;

const authenticateApiKey = (
  auth: Auth,
  env: AuthEnv,
  token: string,
  headers: Headers,
): Effect.Effect<Actor | undefined, DomainError> =>
  Effect.gen(function* () {
    const verified = yield* callAuth(() =>
      auth.api.verifyApiKey({
        body: { key: token, configId: "organization" },
      }),
    );
    // The library also calls a key wrong when it could not look it up. The message is then an
    // object, and otherwise a text.
    if (typeof verified.error?.message === "object")
      return yield* failure("unavailable", "The API key could not be checked.");
    const { key } = verified;
    if (!verified.valid || !key || typeof key.metadata?.createdBy !== "string")
      return undefined;
    const counted = yield* attempt(() =>
      env.API_KEY_RATE_LIMITER?.limit({ key: key.id }),
    );
    if (counted?.success === false)
      return yield* failure(
        "rate_limited",
        "This API key has made too many requests. Wait a minute and try again.",
      );
    return {
      userId: key.metadata.createdBy,
      keyTenantId: key.referenceId,
      permissions: key.permissions?.api ?? [],
      credential: "key" as const,
      headers,
    };
  });

const authenticateOAuthToken = (
  auth: Auth,
  env: AuthEnv,
  token: string,
  headers: Headers,
): Effect.Effect<Actor | undefined, DomainError> =>
  Effect.gen(function* () {
    const claims = yield* callAuth(() =>
      auth.api.verifyAccessToken({ body: { token }, headers }),
    );
    if (typeof claims.sub !== "string" || !claims.aud) return undefined;
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    const matchesApp = audiences.some(
      (audience) =>
        audience === env.APP_URL + "/api" || audience === env.APP_URL + "/mcp",
    );
    if (!matchesApp) return undefined;
    return {
      userId: claims.sub,
      headers,
      credential: "oauth" as const,
      permissions: String(claims.scope ?? "").split(" "),
    };
  }).pipe(
    // A wrong or expired token fails with "unauthorized". An outage has to stay an outage.
    Effect.catchIf(
      (error) => error.code === "unauthorized",
      () => Effect.succeed(undefined),
    ),
  );

export const authenticationLayer = (auth: Auth, env: AuthEnv) =>
  Layer.succeed(AuthService, {
    authenticate: (headers) =>
      Effect.gen(function* () {
        const result = yield* callAuth(() => auth.api.getSession({ headers }));
        if (result) return { userId: result.user.id, headers };
        const token =
          headers.get("authorization")?.replace(/^Bearer /i, "") ??
          headers.get("x-api-key");
        if (!token) return undefined;
        return token.startsWith("org_")
          ? yield* authenticateApiKey(auth, env, token, headers)
          : yield* authenticateOAuthToken(auth, env, token, headers);
      }),
  });
