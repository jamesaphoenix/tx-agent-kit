import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { createAuthClient } from "better-auth/client";
import {
  deviceAuthorizationClient,
  organizationClient,
} from "better-auth/client/plugins";
import { Context, Effect, Layer, Schema } from "effect";
import { noAnswer, UiError } from "./errors";

export const AuthSessionRecordSchema = Schema.Struct({
  id: Schema.String,
  token: Schema.String,
  updatedAt: Schema.String,
});
export type AuthSessionRecord = typeof AuthSessionRecordSchema.Type;

export const AuthSessionDataSchema = Schema.Struct({
  user: Schema.Struct({
    id: Schema.String,
    email: Schema.String,
    name: Schema.String,
    image: Schema.NullOr(Schema.String),
  }),
  session: Schema.Struct({
    ...AuthSessionRecordSchema.fields,
    activeOrganizationId: Schema.NullOr(Schema.String),
  }),
});
export type AuthSessionData = typeof AuthSessionDataSchema.Type;

/** Where the server sends the browser next: to Google, or back to an app that asked for access. */
export const AuthRedirectResultSchema = Schema.Struct({
  url: Schema.optional(Schema.String),
});
export type AuthRedirectResult = typeof AuthRedirectResultSchema.Type;

export interface AuthClientShape {
  readonly signIn: (input: {
    readonly email: string;
    readonly password: string;
  }) => Effect.Effect<AuthRedirectResult, UiError>;
  readonly signInSocial: (input: {
    readonly provider: "google" | "github";
    readonly callbackURL?: string | undefined;
  }) => Effect.Effect<AuthRedirectResult, UiError>;
  readonly signUp: (input: {
    readonly name: string;
    readonly email: string;
    readonly password: string;
  }) => Effect.Effect<AuthRedirectResult, UiError>;
  readonly signOut: () => Effect.Effect<void, UiError>;
  readonly getSession: (options?: {
    readonly disableCookieCache: boolean;
  }) => Effect.Effect<AuthSessionData | null, UiError>;
  readonly updateUser: (input: {
    readonly name: string;
  }) => Effect.Effect<void, UiError>;
  readonly changePassword: (input: {
    readonly currentPassword: string;
    readonly newPassword: string;
    readonly revokeOtherSessions: boolean;
  }) => Effect.Effect<void, UiError>;
  readonly listSessions: () => Effect.Effect<
    ReadonlyArray<AuthSessionRecord>,
    UiError
  >;
  readonly revokeSession: (token: string) => Effect.Effect<void, UiError>;
  readonly setActiveOrganization: (
    organizationId: string,
  ) => Effect.Effect<void, UiError>;
  readonly requestPasswordReset: (input: {
    readonly email: string;
    readonly redirectTo: string;
  }) => Effect.Effect<void, UiError>;
  readonly resetPassword: (input: {
    readonly token: string;
    readonly newPassword: string;
  }) => Effect.Effect<void, UiError>;
  readonly verifyDeviceCode: (userCode: string) => Effect.Effect<void, UiError>;
  readonly consentOAuth: (input: {
    readonly accept: boolean;
    readonly oauthQuery: string;
  }) => Effect.Effect<AuthRedirectResult, UiError>;
}

export class AuthClient extends Context.Service<AuthClient, AuthClientShape>()(
  "@tx-agent-kit/web/lib/auth-client/AuthClient",
) {}

/** What the server says when it refuses. Its OAuth answers use `error_description`. */
interface Refusal {
  readonly code?: string | undefined;
  readonly message?: string | undefined;
  readonly error_description?: string | undefined;
}

/** Sends one request. `refused` is the sentence for a refusal that comes without one. */
const ask = <Data>(
  refused: string,
  request: () => Promise<{ readonly data: Data | null; readonly error: Refusal | null }>,
): Effect.Effect<Data | null, UiError> =>
  Effect.tryPromise({
    try: request,
    catch: (cause) => new UiError({ code: "NoAnswer", message: noAnswer, cause }),
  }).pipe(
    Effect.flatMap(({ data, error }) =>
      error === null
        ? Effect.succeed(data)
        : Effect.fail(
            new UiError({
              code: error.code ?? "Refused",
              message: error.message ?? error.error_description ?? refused,
            }),
          ),
    ),
  );

const redirectOf = <Data extends object>(data: Data | null): AuthRedirectResult =>
  data !== null && "url" in data && typeof data.url === "string" ? { url: data.url } : {};

const recordOf = (session: { readonly id: string; readonly token: string; readonly updatedAt: Date }) => ({
  id: session.id,
  token: session.token,
  updatedAt: session.updatedAt.toISOString(),
});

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

    return {
      signIn: (input) =>
        ask("Unable to sign in. Please try again.", () => client.signIn.email(input)).pipe(
          Effect.map(redirectOf),
        ),
      signInSocial: (input) =>
        ask(`Unable to continue with ${input.provider}. Please try again.`, () =>
          client.signIn.social(input),
        ).pipe(Effect.map(redirectOf)),
      signUp: (input) =>
        ask("Unable to create account. Please try again.", () => client.signUp.email(input)).pipe(
          Effect.map(redirectOf),
        ),
      signOut: () => ask("Unable to sign out.", () => client.signOut()).pipe(Effect.asVoid),
      getSession: (options) =>
        ask("Unable to load session.", () =>
          client.getSession(options ? { query: options } : undefined),
        ).pipe(
          Effect.map(
            (data) =>
              data && {
                user: {
                  id: data.user.id,
                  email: data.user.email,
                  name: data.user.name,
                  image: data.user.image ?? null,
                },
                session: {
                  ...recordOf(data.session),
                  activeOrganizationId: data.session.activeOrganizationId ?? null,
                },
              },
          ),
        ),
      updateUser: (input) =>
        ask("Unable to update profile.", () => client.updateUser(input)).pipe(Effect.asVoid),
      changePassword: (input) =>
        ask("Unable to change password.", () => client.changePassword(input)).pipe(Effect.asVoid),
      listSessions: () =>
        ask("Unable to load sessions.", () => client.listSessions()).pipe(
          Effect.map((sessions) => (sessions ?? []).map(recordOf)),
        ),
      revokeSession: (token) =>
        ask("Unable to revoke session.", () => client.revokeSession({ token })).pipe(Effect.asVoid),
      setActiveOrganization: (organizationId) =>
        ask("Unable to switch organization.", () =>
          client.organization.setActive({ organizationId }),
        ).pipe(Effect.asVoid),
      requestPasswordReset: (input) =>
        ask("Unable to send reset link.", () => client.requestPasswordReset(input)).pipe(
          Effect.asVoid,
        ),
      resetPassword: (input) =>
        ask("Unable to reset password.", () => client.resetPassword(input)).pipe(Effect.asVoid),
      // The first request ties the code to this person. Only they can approve it then.
      verifyDeviceCode: (userCode) =>
        ask("Invalid device code.", () => client.device({ query: { user_code: userCode } })).pipe(
          Effect.andThen(
            ask("Unable to authorize device.", () => client.device.approve({ userCode })),
          ),
          Effect.asVoid,
        ),
      consentOAuth: ({ accept, oauthQuery }) =>
        ask("Unable to process authorization consent.", () =>
          client.oauth2.consent({ accept, oauth_query: oauthQuery }),
        ).pipe(Effect.map(redirectOf)),
    };
  },
);
