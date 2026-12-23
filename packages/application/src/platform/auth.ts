import type { DatabaseBinding } from "@tx-agent-kit/runtime";
import { apiKey } from "@better-auth/api-key";
import { drizzleAdapter, type DrizzleAdapterConfig } from "@better-auth/drizzle-adapter";
import { getOAuthProviderApi, oauthProvider } from "@better-auth/oauth-provider";
import { authAdapterSchema } from "@domains/auth";
import { Organizations } from "@domains/organization";
import {
  authDatabaseProvider,
  connect,
  controlDbLayer,
  failure,
  provideScoped,
  run,
  type DomainError,
} from "@tx-agent-kit/runtime";
import { createAccessControl } from "better-auth/plugins/access";
import { defaultStatements, adminAc, ownerAc, memberAc } from "better-auth/plugins/organization/access";
import { betterAuth } from "better-auth";
import { APIError, createAuthEndpoint, isAPIError } from "better-auth/api";
import {
  bearer,
  deviceAuthorization,
  organization as organizationPlugin,
} from "better-auth/plugins";
import type { Table } from "drizzle-orm";
import { Effect, Layer, Predicate, Schema } from "effect";
import { AuthGuards } from "./auth-guards";
import { hashPassword, verifyPassword } from "./auth-password";
interface AuthOptions {
  /** Takes what the library logs. */
  log?: (entry: Effect.Effect<void>) => void;
  /** On a developer's machine nobody guesses passwords, and the CLI signs in for every command. */
  isLocal?: boolean;
  cookiePrefix?: string;
  operationScopes?: readonly string[];
  secret: string;
  baseURL: string;
  organizationSchema: Record<string, Table>;
  google?: {
    clientId: string;
    clientSecret: string;
  };
  sendEmail?: (
    to: string,
    subject: string,
    text: string,
    key: string,
  ) => Promise<void>;
}

/** Every running app has a database. Generating a schema needs none, only the kind of its tables. */
export type AuthConfig = AuthOptions &
  (
    | { schemaOnly: DrizzleAdapterConfig["provider"]; control?: undefined }
    | { schemaOnly?: undefined; control: DatabaseBinding }
  );
const baseOAuthOptions = (operationScopes: readonly string[] = []) => ({
  loginPage: "/sign-in",
  consentPage: "/authorize",
  disableJwtPlugin: true as const,
  scopes: [
    "openid",
    "profile",
    "email",
    "offline_access",
    "api:read",
    "api:write",
    ...operationScopes,
  ],
  allowDynamicClientRegistration: true,
  allowUnauthenticatedClientRegistration: true,
});
const oauthOptions = (
  baseURL: string,
  operationScopes: readonly string[] = [],
) => ({
  ...baseOAuthOptions(operationScopes),
  resources: [baseURL + "/api", baseURL + "/mcp"],
  // All auth instances of a process remember together that these rows exist.
  resourceSeedScope: "process" as const,
  clientRegistrationDefaultResources: [baseURL + "/api", baseURL + "/mcp"],
});
/**
 * Checks an OAuth access token from server code through `auth.api.verifyAccessToken`. Better Auth
 * supplies the endpoint context, and the endpoint is never reachable over HTTP.
 */
const accessTokenPlugin = (
  options: Parameters<typeof getOAuthProviderApi>[1],
) => ({
  id: "access-token" as const,
  endpoints: {
    verifyAccessToken: createAuthEndpoint.serverOnly(
      {
        method: "POST",
        body: Schema.toStandardSchemaV1(Schema.Struct({ token: Schema.String })),
      },
      async (context) =>
        getOAuthProviderApi(context, options).requireActiveAccessToken(
          context.body.token,
        ),
    ),
  },
});
type OAuthPluginRaw = ReturnType<typeof oauthProvider>;
type OAuthAuthorizeRaw = OAuthPluginRaw["endpoints"]["oauth2Authorize"];
type OAuthPlugin = Omit<OAuthPluginRaw, "endpoints"> & {
  endpoints: Omit<OAuthPluginRaw["endpoints"], "oauth2Authorize"> & {
    oauth2Authorize: ((
      ...args: Parameters<OAuthAuthorizeRaw>
    ) => ReturnType<OAuthAuthorizeRaw>) &
      Omit<OAuthAuthorizeRaw, "options"> & {
        options: Omit<OAuthAuthorizeRaw["options"], "metadata">;
      };
  };
};
const organizationAccess = createAccessControl({...defaultStatements,apiKey:["create","read","update","delete"] as const});
const keyAdministrator = ["create","read","update","delete"] as const;
const organizationRoles = {
  owner:organizationAccess.newRole({...ownerAc.statements,apiKey:keyAdministrator}),
  admin:organizationAccess.newRole({...adminAc.statements,apiKey:keyAdministrator}),
  member:organizationAccess.newRole({...memberAc.statements,apiKey:[]}),
};
/** A Google sign-in that took more than ten minutes, or that ended in another browser. */
const STALE_SIGN_IN = [
  "state_not_found",
  "state_mismatch",
  "state_security_mismatch",
  "state_invalid",
];

const isFailureOfOurs = <Detail>(detail: Detail): boolean => {
  if (isAPIError(detail)) return detail.statusCode >= 500;
  return (
    detail instanceof Error &&
    !(Predicate.hasProperty(detail, "code") && STALE_SIGN_IN.some((code) => code === detail.code))
  );
};

/**
 * The library answers some failures by itself, such as a sign-up that could not be saved, and tells
 * only its logger why. It calls everything an error, also a wrong API key.
 */
const libraryLog =
  (write: (entry: Effect.Effect<void>) => void) =>
  <Part>(_level: string, ...parts: readonly Part[]) => {
    const details = parts.map((part) =>
      Predicate.hasProperty(part, "error") ? part.error : part,
    );
    const log = details.some(isFailureOfOurs) ? Effect.logError : Effect.logWarning;
    write(log("Better Auth:", ...details));
  };

export const createAuth = (config: AuthConfig) => {
  const guards = config.schemaOnly
    ? undefined
    : Layer.fresh(
        AuthGuards.Live.pipe(
          Layer.provide(Organizations.Live),
          Layer.provide(controlDbLayer(config.control)),
        ),
      );
  const guarded = <A>(program: Effect.Effect<A, DomainError, AuthGuards>) =>
    run(
      (guards
        ? provideScoped(program, guards)
        : Effect.fail(
            failure(
              "unavailable",
              "Auth guards are not available in schema-only mode.",
            ),
          )
      ).pipe(
        Effect.mapError((error) =>
          error.code === "conflict"
            ? new APIError("CONFLICT", { message: error.message })
            : error,
        ),
      ),
    );
  const oauth = config.schemaOnly
    ? baseOAuthOptions(config.operationScopes)
    : oauthOptions(config.baseURL, config.operationScopes);
  return betterAuth({
    secret: config.secret,
    ...(config.cookiePrefix ? { advanced: { cookiePrefix: config.cookiePrefix } } : {}),
    baseURL: config.baseURL,
    basePath: "/api/auth",
    logger: config.log
      ? { level: "error", log: libraryLog(config.log) }
      : { disabled: true },
    onAPIError: { throw: true },
    // The library's limits for guessing at sign-in, for each IP address. Its general limit stays
    // off: that one also refuses a client that asks slowly for long enough, like a waiting CLI.
    rateLimit: { enabled: !config.isLocal, max: Infinity },
    database: drizzleAdapter(config.schemaOnly ? {} : connect(config.control), {
      provider: config.schemaOnly ?? authDatabaseProvider,
      schema: {
        ...authAdapterSchema,
        ...config.organizationSchema,
      },
      transaction: false,
    }),
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      requireEmailVerification: false,
      minPasswordLength: 12,
      password: {
        hash: hashPassword,
        verify: (input) => run(verifyPassword(input)),
      },
      sendResetPassword: async ({ user, url, token }) => {
        if (!config.sendEmail)
          throw new APIError("INTERNAL_SERVER_ERROR", {
            message: "Email delivery is not configured",
          });
        await config.sendEmail(
          user.email,
          "Reset your password",
          url,
          `reset:${token}`,
        );
      },
    },
    socialProviders: config.google ? { google: config.google } : {},
    plugins: [
      bearer(),
      apiKey({
        configId: "organization",
        defaultPrefix: "org_",
        references: "organization",
        enableMetadata: true,
        // Its count only starts again after a pause, so it refuses a key that is never idle.
        rateLimit: { enabled: false },
      }),
      deviceAuthorization({
        verificationUri: "/device",
        validateClient: (id) => id === "tx-agent-kit-cli",
      }),
      ((): OAuthPlugin => oauthProvider(oauth))(),
      accessTokenPlugin(oauth),
      organizationPlugin({
        ac: organizationAccess,
        roles: organizationRoles,
        teams: { enabled: true },
        organizationHooks: {
          beforeDeleteOrganization: ({ organization: current, user }) =>
            guarded(
              AuthGuards.use((s) => s.deleteOrganization(current.id, user.id)),
            ),
          beforeRemoveMember: ({ member: current }) =>
            guarded(AuthGuards.use((s) => s.removeMember(current))),
          beforeUpdateMemberRole: ({ member: current, newRole }) =>
            guarded(AuthGuards.use((s) => s.updateRole(current.role, newRole))),
        },
        sendInvitationEmail: async (data) => {
          if (!config.sendEmail)
            throw new APIError("INTERNAL_SERVER_ERROR", {
              message: "Email delivery is not configured",
            });
          await config.sendEmail(
            data.email,
            `Join ${data.organization.name}`,
            `${config.baseURL}/invite/${data.id}`,
            `invite:${data.id}`,
          );
        },
      }),
    ],
  });
};
export type Auth = ReturnType<typeof createAuth>;
