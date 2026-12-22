import { EdgeApi } from "@tx-agent-kit/application/api";
import { Effect, Layer, Schema } from "effect";
import { Command, Query, UiHttpApi } from "effect/ui";
import {
  AuthClient,
  AuthNullableSessionSchema,
  AuthRedirectResultSchema,
  AuthSessionRecordSchema,
} from "@/lib/auth-client";
import { EdgeClient, setActiveTenantId } from "@/lib/edge-client";
import { UiError } from "@/lib/errors";
import {
  CapabilitiesTag,
  FeedbackTag,
  IdentityTag,
  ModulesTag,
  OrganizationsTag,
  PermissionsTag,
  SessionTag,
  WorkspacesTag,
} from "@/lib/query-tags";

export class SessionQuery extends Query.Service<SessionQuery>()(
  "auth/Session",
  {
    success: AuthNullableSessionSchema,
    error: UiError,
    staleTime: "30 seconds",
    tags: [SessionTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const auth = yield* AuthClient;
      return () => auth.getSession();
    }),
  );
}

export class SessionsListQuery extends Query.Service<SessionsListQuery>()(
  "auth/SessionsList",
  {
    success: Schema.Array(AuthSessionRecordSchema),
    error: UiError,
    staleTime: "30 seconds",
    tags: [SessionTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const auth = yield* AuthClient;
      return () => auth.listSessions();
    }),
  );
}

export class IdentityQuery extends UiHttpApi.QueryService<IdentityQuery>()(
  "auth/Identity",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "auth",
    endpoint: "identity",
    staleTime: "1 minute",
    tags: [IdentityTag],
  },
) {}

export class CapabilitiesQuery extends UiHttpApi.QueryService<CapabilitiesQuery>()(
  "auth/Capabilities",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "auth",
    endpoint: "getCapabilities",
    staleTime: "1 minute",
    tags: [CapabilitiesTag],
  },
) {}

export class ModulesQuery extends UiHttpApi.QueryService<ModulesQuery>()(
  "modules/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "modulesPublic",
    endpoint: "getModules",
    staleTime: "5 minutes",
    tags: [ModulesTag],
  },
) {}

export class SignInCommand extends Command.Service<SignInCommand>()(
  "auth/SignIn",
  {
    args: { email: Schema.String, password: Schema.String },
    success: AuthRedirectResultSchema,
    error: UiError,
    invalidates: () => [SessionTag, IdentityTag, OrganizationsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const auth = yield* AuthClient;
      return ({ email, password }) =>
        Effect.gen(function* () {
          const result = yield* auth.signIn({ email, password });
          const session = yield* auth.getSession({ disableCookieCache: true });
          if (!session) {
            return yield* new UiError({
                code: "SessionUnavailable",
                message:
                  "Your session could not be established. Please sign in.",
              });
          }
          return result;
        });
    }),
  );
}

export class SignUpCommand extends Command.Service<SignUpCommand>()(
  "auth/SignUp",
  {
    args: {
      name: Schema.String,
      email: Schema.String,
      password: Schema.String,
    },
    success: AuthRedirectResultSchema,
    error: UiError,
    invalidates: () => [SessionTag, IdentityTag, OrganizationsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const auth = yield* AuthClient;
      return ({ name, email, password }) =>
        Effect.gen(function* () {
          const result = yield* auth.signUp({ name, email, password });
          const session = yield* auth.getSession({ disableCookieCache: true });
          if (!session) {
            return yield* new UiError({
                code: "SessionUnavailable",
                message:
                  "Your session could not be established. Please sign in.",
              });
          }
          return result;
        });
    }),
  );
}

export class SignOutCommand extends Command.Service<SignOutCommand>()(
  "auth/SignOut",
  {
    success: Schema.Struct({ ok: Schema.Boolean }),
    error: UiError,
    invalidates: () => [
      SessionTag,
      IdentityTag,
      CapabilitiesTag,
      OrganizationsTag,
      PermissionsTag,
      WorkspacesTag,
      FeedbackTag,
    ],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const auth = yield* AuthClient;
      return () =>
        auth.signOut().pipe(
          Effect.ensuring(
            Effect.sync(() => {
              setActiveTenantId(null);
            }),
          ),
          Effect.as({ ok: true }),
        );
    }),
  );
}

export class UpdateProfileCommand extends Command.Service<UpdateProfileCommand>()(
  "auth/UpdateProfile",
  {
    args: { name: Schema.String },
    success: Schema.Struct({ ok: Schema.Boolean }),
    error: UiError,
    invalidates: () => [SessionTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const auth = yield* AuthClient;
      return ({ name }) => auth.updateUser({ name }).pipe(Effect.as({ ok: true }));
    }),
  );
}

export class ChangePasswordCommand extends Command.Service<ChangePasswordCommand>()(
  "auth/ChangePassword",
  {
    args: {
      currentPassword: Schema.String,
      newPassword: Schema.String,
    },
    success: Schema.Struct({ ok: Schema.Boolean }),
    error: UiError,
    invalidates: () => [SessionTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const auth = yield* AuthClient;
      return ({ currentPassword, newPassword }) =>
        auth
          .changePassword({
            currentPassword,
            newPassword,
            revokeOtherSessions: true,
          })
          .pipe(Effect.as({ ok: true }));
    }),
  );
}

export class RevokeSessionCommand extends Command.Service<RevokeSessionCommand>()(
  "auth/RevokeSession",
  {
    args: { token: Schema.String },
    success: Schema.Struct({ ok: Schema.Boolean }),
    error: UiError,
    invalidates: () => [SessionTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const auth = yield* AuthClient;
      return ({ token }) =>
        auth.revokeSession(token).pipe(Effect.as({ ok: true }));
    }),
  );
}

export class SetActiveOrganizationCommand extends Command.Service<SetActiveOrganizationCommand>()(
  "auth/SetActiveOrganization",
  {
    args: { organizationId: Schema.String },
    success: Schema.Struct({ ok: Schema.Boolean }),
    error: UiError,
    invalidates: () => [SessionTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const auth = yield* AuthClient;
      return ({ organizationId }) =>
        auth.setActiveOrganization(organizationId).pipe(Effect.as({ ok: true }));
    }),
  );
}

export class RequestPasswordResetCommand extends Command.Service<RequestPasswordResetCommand>()(
  "auth/RequestPasswordReset",
  {
    args: { email: Schema.String, redirectTo: Schema.String },
    success: Schema.Struct({ ok: Schema.Boolean }),
    error: UiError,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const auth = yield* AuthClient;
      return ({ email, redirectTo }) =>
        auth
          .requestPasswordReset({ email, redirectTo })
          .pipe(Effect.as({ ok: true }));
    }),
  );
}

export class ResetPasswordCommand extends Command.Service<ResetPasswordCommand>()(
  "auth/ResetPassword",
  {
    args: { token: Schema.String, newPassword: Schema.String },
    success: Schema.Struct({ ok: Schema.Boolean }),
    error: UiError,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const auth = yield* AuthClient;
      return ({ token, newPassword }) =>
        auth.resetPassword({ token, newPassword }).pipe(Effect.as({ ok: true }));
    }),
  );
}

export class VerifyDeviceCodeCommand extends Command.Service<VerifyDeviceCodeCommand>()(
  "auth/VerifyDeviceCode",
  {
    args: { userCode: Schema.String },
    success: Schema.Struct({ ok: Schema.Boolean }),
    error: UiError,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const auth = yield* AuthClient;
      return ({ userCode }) =>
        auth.verifyDeviceCode(userCode).pipe(Effect.as({ ok: true }));
    }),
  );
}

export class SignInSocialCommand extends Command.Service<SignInSocialCommand>()(
  "auth/SignInSocial",
  {
    args: {
      provider: Schema.Literals(["google", "github"]),
      callbackURL: Schema.optional(Schema.String),
    },
    success: AuthRedirectResultSchema,
    error: UiError,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const auth = yield* AuthClient;
      return ({ provider, callbackURL }) =>
        auth.signInSocial({ provider, callbackURL });
    }),
  );
}

export class ConsentOAuthCommand extends Command.Service<ConsentOAuthCommand>()(
  "auth/ConsentOAuth",
  {
    args: { accept: Schema.Boolean, oauthQuery: Schema.String },
    success: AuthRedirectResultSchema,
    error: UiError,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const auth = yield* AuthClient;
      return ({ accept, oauthQuery }) =>
        auth.consentOAuth({ accept, oauthQuery });
    }),
  );
}

export const AuthLayer = Layer.mergeAll(
  SessionQuery.layer,
  SessionsListQuery.layer,
  IdentityQuery.layer,
  CapabilitiesQuery.layer,
  ModulesQuery.layer,
  SignInCommand.layer,
  SignUpCommand.layer,
  SignOutCommand.layer,
  UpdateProfileCommand.layer,
  ChangePasswordCommand.layer,
  RevokeSessionCommand.layer,
  SetActiveOrganizationCommand.layer,
  RequestPasswordResetCommand.layer,
  ResetPasswordCommand.layer,
  VerifyDeviceCodeCommand.layer,
  SignInSocialCommand.layer,
  ConsentOAuthCommand.layer,
);
