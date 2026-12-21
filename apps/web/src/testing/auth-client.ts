import { Effect, Layer } from "effect";
import {
  AuthClient,
  type AuthClientShape,
  type AuthSessionData,
} from "@/lib/auth-client";

export const defaultTestSession: AuthSessionData = {
  user: {
    id: "user-1",
    email: "owner@example.test",
    name: "Alex Owner",
    image: null,
  },
  session: {
    id: "sess-1",
    token: "tok-current",
    updatedAt: "2026-10-01T10:00:00.000Z",
    activeOrganizationId: "org-1",
  },
};

export function AuthClientTest(
  overrides: Partial<AuthClientShape> = {},
): Layer.Layer<AuthClient> {
  return Layer.succeed(AuthClient, {
    signIn: () => Effect.succeed({}),
    signInSocial: () => Effect.succeed({}),
    signUp: () => Effect.succeed({}),
    signOut: () => Effect.void,
    getSession: () => Effect.succeed(defaultTestSession),
    updateUser: () => Effect.void,
    changePassword: () => Effect.void,
    listSessions: () => Effect.succeed([defaultTestSession.session]),
    revokeSession: () => Effect.void,
    setActiveOrganization: () => Effect.void,
    requestPasswordReset: () => Effect.void,
    resetPassword: () => Effect.void,
    verifyDeviceCode: () => Effect.void,
    consentOAuth: () => Effect.succeed({}),
    ...overrides,
  });
}
