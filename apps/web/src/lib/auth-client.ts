import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { createAuthClient } from "better-auth/client";
import {
  deviceAuthorizationClient,
  organizationClient,
} from "better-auth/client/plugins";
import { Context, Effect, Layer, Schema } from "effect";
import { UiError } from "./errors";

export const AuthUserSchema = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  name: Schema.String,
  image: Schema.NullOr(Schema.String),
});
export type AuthUser = typeof AuthUserSchema.Type;

export const AuthSessionRecordSchema = Schema.Struct({
  id: Schema.String,
  token: Schema.String,
  updatedAt: Schema.String,
  activeOrganizationId: Schema.NullOr(Schema.String),
});
export type AuthSessionRecord = typeof AuthSessionRecordSchema.Type;

export const AuthSessionDataSchema = Schema.Struct({
  user: AuthUserSchema,
  session: AuthSessionRecordSchema,
});
export type AuthSessionData = typeof AuthSessionDataSchema.Type;

export const AuthNullableSessionSchema = Schema.NullOr(AuthSessionDataSchema);
export type AuthNullableSession = typeof AuthNullableSessionSchema.Type;

export const AuthRedirectResultSchema = Schema.Struct({
  url: Schema.optional(Schema.String),
});
export type AuthRedirectResult = typeof AuthRedirectResultSchema.Type;

export interface SignInInput {
  readonly email: string;
  readonly password: string;
}

export interface SignUpInput {
  readonly name: string;
  readonly email: string;
  readonly password: string;
}

export interface UpdateUserInput {
  readonly name: string;
}

export interface ChangePasswordInput {
  readonly currentPassword: string;
  readonly newPassword: string;
  readonly revokeOtherSessions?: boolean | undefined;
}

export interface RequestPasswordResetInput {
  readonly email: string;
  readonly redirectTo: string;
}

export interface ResetPasswordInput {
  readonly token: string;
  readonly newPassword: string;
}

export interface ConsentOAuthInput {
  readonly accept: boolean;
  readonly oauthQuery: string;
}

export interface SignInSocialInput {
  readonly provider: "google" | "github";
  readonly callbackURL?: string | undefined;
}

export interface AuthClientShape {
  readonly signIn: (
    input: SignInInput,
  ) => Effect.Effect<AuthRedirectResult, UiError>;
  readonly signInSocial: (
    input: SignInSocialInput,
  ) => Effect.Effect<AuthRedirectResult, UiError>;
  readonly signUp: (
    input: SignUpInput,
  ) => Effect.Effect<AuthRedirectResult, UiError>;
  readonly signOut: () => Effect.Effect<void, UiError>;
  readonly getSession: (options?: {
    readonly disableCookieCache?: boolean | undefined;
  }) => Effect.Effect<AuthNullableSession, UiError>;
  readonly updateUser: (
    input: UpdateUserInput,
  ) => Effect.Effect<void, UiError>;
  readonly changePassword: (
    input: ChangePasswordInput,
  ) => Effect.Effect<void, UiError>;
  readonly listSessions: () => Effect.Effect<
    ReadonlyArray<AuthSessionRecord>,
    UiError
  >;
  readonly revokeSession: (token: string) => Effect.Effect<void, UiError>;
  readonly setActiveOrganization: (
    organizationId: string,
  ) => Effect.Effect<void, UiError>;
  readonly requestPasswordReset: (
    input: RequestPasswordResetInput,
  ) => Effect.Effect<void, UiError>;
  readonly resetPassword: (
    input: ResetPasswordInput,
  ) => Effect.Effect<void, UiError>;
  readonly verifyDeviceCode: (userCode: string) => Effect.Effect<void, UiError>;
  readonly consentOAuth: (
    input: ConsentOAuthInput,
  ) => Effect.Effect<AuthRedirectResult, UiError>;
}

export class AuthClient extends Context.Service<AuthClient, AuthClientShape>()(
  "@tx-agent-kit/web/lib/auth-client/AuthClient",
) {}

interface BetterAuthErrorLike {
  readonly message?: string | undefined;
  readonly error_description?: string | undefined;
  readonly code?: string | undefined;
}

function authFailure(
  error: BetterAuthErrorLike | null | undefined,
  fallback: string,
): UiError {
  return new UiError({
    code: error?.code ?? "AuthError",
    message: error?.message ?? error?.error_description ?? fallback,
  });
}

function isoDate(value: Date | string | number | undefined): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "number") return new Date(value).toISOString();
  if (typeof value === "string" && value.length > 0) return value;
  return new Date(0).toISOString();
}

const DeviceErrorBodySchema = Schema.fromJsonString(
  Schema.Struct({ error_description: Schema.optional(Schema.String) }),
);

export const AuthClientLive: Layer.Layer<AuthClient> = Layer.sync(
  AuthClient,
  () => {
    const client = createAuthClient({
      basePath: "/api/auth",
      plugins: [
        deviceAuthorizationClient(),
        oauthProviderClient(),
        organizationClient({ teams: { enabled: true } }),
      ],
    });

    const runAuth = <A>(
      thunk: () => Promise<A>,
      fallback: string,
    ): Effect.Effect<A, UiError> =>
      Effect.tryPromise({
        try: thunk,
        catch: (err) =>
          new UiError({
            code: "AuthError",
            message: err instanceof Error ? err.message : fallback,
          }),
      });

    return {
      signIn: ({ email, password }) =>
        runAuth(
          () => client.signIn.email({ email, password }),
          "Unable to sign in. Please try again.",
        ).pipe(
          Effect.flatMap((result) => {
            if (result.error) {
              return Effect.fail(
                authFailure(result.error, "Unable to sign in. Please try again."),
              );
            }
            const maybeUrl =
              result.data &&
              "url" in result.data &&
              typeof result.data.url === "string"
                ? result.data.url
                : undefined;
            return Effect.succeed(
              maybeUrl !== undefined ? { url: maybeUrl } : {},
            );
          }),
        ),

      signInSocial: ({ provider, callbackURL }) =>
        runAuth(
          () =>
            client.signIn.social({
              provider,
              ...(callbackURL ? { callbackURL } : {}),
            }),
          `Unable to continue with ${provider}. Please try again.`,
        ).pipe(
          Effect.flatMap((result) => {
            if (result.error) {
              return Effect.fail(
                authFailure(
                  result.error,
                  `Unable to continue with ${provider}. Please try again.`,
                ),
              );
            }
            const maybeUrl =
              result.data &&
              "url" in result.data &&
              typeof result.data.url === "string"
                ? result.data.url
                : undefined;
            return Effect.succeed(
              maybeUrl !== undefined ? { url: maybeUrl } : {},
            );
          }),
        ),

      signUp: ({ name, email, password }) =>
        runAuth(
          () => client.signUp.email({ name, email, password }),
          "Unable to create account. Please try again.",
        ).pipe(
          Effect.flatMap((result) => {
            if (result.error) {
              return Effect.fail(
                authFailure(
                  result.error,
                  "Unable to create account. Please try again.",
                ),
              );
            }
            const maybeUrl =
              result.data &&
              "url" in result.data &&
              typeof result.data.url === "string"
                ? result.data.url
                : undefined;
            return Effect.succeed(
              maybeUrl !== undefined ? { url: maybeUrl } : {},
            );
          }),
        ),

      signOut: () =>
        runAuth(() => client.signOut(), "Unable to sign out.").pipe(
          Effect.flatMap((result) =>
            result.error
              ? Effect.fail(authFailure(result.error, "Unable to sign out."))
              : Effect.void,
          ),
        ),

      getSession: (options) =>
        runAuth(
          () =>
            client.getSession(
              options?.disableCookieCache
                ? { query: { disableCookieCache: true } }
                : undefined,
            ),
          "Unable to load session.",
        ).pipe(
          Effect.flatMap((result) => {
            if (result.error) {
              return Effect.fail(
                authFailure(result.error, "Unable to load session."),
              );
            }
            if (!result.data) {
              return Effect.succeed(null);
            }
            const activeOrganizationId =
              "activeOrganizationId" in result.data.session &&
              typeof result.data.session.activeOrganizationId === "string"
                ? result.data.session.activeOrganizationId
                : null;
            return Effect.succeed({
              user: {
                id: result.data.user.id,
                email: result.data.user.email,
                name: result.data.user.name,
                image: result.data.user.image ?? null,
              },
              session: {
                id: result.data.session.id,
                token: result.data.session.token,
                updatedAt: isoDate(result.data.session.updatedAt),
                activeOrganizationId,
              },
            });
          }),
        ),

      updateUser: ({ name }) =>
        runAuth(
          () => client.updateUser({ name }),
          "Unable to update profile.",
        ).pipe(
          Effect.flatMap((result) =>
            result.error
              ? Effect.fail(
                  authFailure(result.error, "Unable to update profile."),
                )
              : Effect.void,
          ),
        ),

      changePassword: ({
        currentPassword,
        newPassword,
        revokeOtherSessions = true,
      }) =>
        runAuth(
          () =>
            client.changePassword({
              currentPassword,
              newPassword,
              revokeOtherSessions,
            }),
          "Unable to change password.",
        ).pipe(
          Effect.flatMap((result) =>
            result.error
              ? Effect.fail(
                  authFailure(result.error, "Unable to change password."),
                )
              : Effect.void,
          ),
        ),

      listSessions: () =>
        runAuth(() => client.listSessions(), "Unable to load sessions.").pipe(
          Effect.flatMap((result) => {
            if (result.error) {
              return Effect.fail(
                authFailure(result.error, "Unable to load sessions."),
              );
            }
            const items = (result.data ?? []).map((item) => ({
              id: item.id,
              token: item.token,
              updatedAt: isoDate(item.updatedAt),
              activeOrganizationId:
                "activeOrganizationId" in item &&
                typeof item.activeOrganizationId === "string"
                  ? item.activeOrganizationId
                  : null,
            }));
            return Effect.succeed(items);
          }),
        ),

      revokeSession: (token) =>
        runAuth(
          () => client.revokeSession({ token }),
          "Unable to revoke session.",
        ).pipe(
          Effect.flatMap((result) =>
            result.error
              ? Effect.fail(
                  authFailure(result.error, "Unable to revoke session."),
                )
              : Effect.void,
          ),
        ),

      setActiveOrganization: (organizationId) =>
        runAuth(
          () => client.organization.setActive({ organizationId }),
          "Unable to switch organization.",
        ).pipe(
          Effect.flatMap((result) =>
            result.error
              ? Effect.fail(
                  authFailure(result.error, "Unable to switch organization."),
                )
              : Effect.void,
          ),
        ),

      requestPasswordReset: ({ email, redirectTo }) =>
        runAuth(
          () => client.requestPasswordReset({ email, redirectTo }),
          "Unable to send reset link.",
        ).pipe(
          Effect.flatMap((result) =>
            result.error
              ? Effect.fail(
                  authFailure(result.error, "Unable to send reset link."),
                )
              : Effect.void,
          ),
        ),

      resetPassword: ({ token, newPassword }) =>
        runAuth(
          () => client.resetPassword({ token, newPassword }),
          "Unable to reset password.",
        ).pipe(
          Effect.flatMap((result) =>
            result.error
              ? Effect.fail(
                  authFailure(result.error, "Unable to reset password."),
                )
              : Effect.void,
          ),
        ),

      verifyDeviceCode: (userCode) =>
        Effect.gen(function* () {
          const review = yield* runAuth(
            () =>
              globalThis.fetch(
                `/api/auth/device?user_code=${encodeURIComponent(userCode)}`,
                { credentials: "include" },
              ),
            "Invalid device code.",
          );
          if (!review.ok) {
            const payload = yield* runAuth(() => review.text(), "Invalid device code.").pipe(
              Effect.flatMap(Schema.decodeEffect(DeviceErrorBodySchema)),
              Effect.catch(() => Effect.succeed({ error_description: undefined })),
            );
            return yield* new UiError({
                code: "InvalidDeviceCode",
                message: payload.error_description ?? "Invalid device code.",
              });
          }
          const approved = yield* runAuth(
            () => client.device.approve({ userCode }),
            "Unable to authorize device.",
          );
          if (approved.error) {
            return yield* authFailure(approved.error, "Unable to authorize device.");
          }
        }),

      consentOAuth: ({ accept, oauthQuery }) =>
        runAuth(
          () =>
            client.oauth2.consent({
              accept,
              oauth_query: oauthQuery,
            }),
          "Unable to process authorization consent.",
        ).pipe(
          Effect.flatMap((result) => {
            if (result.error) {
              return Effect.fail(
                authFailure(
                  result.error,
                  "Unable to process authorization consent.",
                ),
              );
            }
            const url =
              result.data &&
              "url" in result.data &&
              typeof result.data.url === "string"
                ? result.data.url
                : undefined;
            return Effect.succeed(url !== undefined ? { url } : {});
          }),
        ),
    };
  },
);
