import { AuthDirectory } from "@domains/auth";
import type { Actor, DomainError, AppEnv } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { authorize, authorizeWorkspace, inControl } from "./context";
import type { OperationContract } from "./contract";
import {
  enabledModules,
  evaluateCallerAccess,
  evaluateOperationAccess,
  type AuthorizationSnapshot,
} from "./operation-access";

export interface Selection {
  readonly tenantId?: string;
  readonly workspaceId?: string;
}

export const systemAdministrator = (env: AppEnv, actor: Actor) =>
  Effect.gen(function* () {
    const allowedEmails = env.SYSTEM_ADMIN_EMAILS?.split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (!allowedEmails?.length) return false;
    const found = yield* inControl(
      env,
      AuthDirectory.use((s) => s.findUserEmailVerified(actor.userId)),
      AuthDirectory.Live,
    );
    if (!found || !allowedEmails.includes(found.email.toLowerCase()))
      return false;
    // Sign-up is open, so a listed address proves nothing until verified.
    // Local runtimes have no verification flow and are reachable only by the developer.
    return found.emailVerified || env.ENVIRONMENT === "local";
  });

/** Resolve actor, organization membership, workspace assignment, and admin status ONCE per request. */
export const resolveAuthorizationSnapshot = (
  env: AppEnv,
  actor: Actor | undefined,
  selection: Selection,
  options: { readonly checkSystemAdmin?: boolean } = {},
): Effect.Effect<AuthorizationSnapshot, DomainError> =>
  Effect.gen(function* () {
    const tenantId = selection.tenantId ?? actor?.keyTenantId;
    const workspaceId = selection.workspaceId;

    let membershipRoles: ReadonlySet<string> | undefined;
    let workspaceAuthorized = false;
    if (actor && tenantId) {
      const membership = yield* authorize(env, actor, tenantId);
      membershipRoles = new Set(
        membership.role.split(",").map((role) => role.trim()),
      );
      if (workspaceId) {
        yield* authorizeWorkspace(env, actor, {
          tenantId,
          workspaceId,
          existingMembership: membership,
        });
        workspaceAuthorized = true;
      }
    }

    const isSystemAdmin =
      actor && options.checkSystemAdmin
        ? yield* systemAdministrator(env, actor)
        : false;

    return {
      enabledModules: enabledModules(env),
      actor,
      isSystemAdmin,
      tenantId,
      workspaceId,
      membershipRoles,
      workspaceAuthorized,
    };
  });

/** Current credential and membership are evaluated at discovery AND invocation. */
export const authorizeOperation = (
  env: AppEnv,
  actor: Actor | undefined,
  operation: OperationContract,
  selection: Selection,
): Effect.Effect<"allowed" | "requires_context", DomainError> =>
  Effect.gen(function* () {
    const decision =
      evaluateCallerAccess({ enabledModules: enabledModules(env), actor }, operation) ??
      evaluateOperationAccess(
        yield* resolveAuthorizationSnapshot(env, actor, selection, {
          checkSystemAdmin: operation.access === "systemAdmin",
        }),
        operation,
      );
    if (!decision.allowed) return yield* decision.error;
    return decision.status;
  });
