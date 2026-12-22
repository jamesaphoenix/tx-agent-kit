import { AuthDirectory } from "@domains/auth";
import {
  failure,
  type Actor,
  type DomainError,
  type EdgeEnv,
} from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { authorize, authorizeWorkspace, inControl } from "./context";
import type { OperationContract } from "./contract";
import {
  evaluateOperationAccess,
  type AuthorizationSnapshot,
} from "./operation-access";
import { grantAllows } from "./policy";

export interface Selection {
  readonly tenantId?: string;
  readonly workspaceId?: string;
}

export const systemAdministrator = (env: EdgeEnv, actor: Actor) =>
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
  env: EdgeEnv,
  actor: Actor | undefined,
  selection: Selection,
  options: { readonly checkSystemAdmin?: boolean } = {},
): Effect.Effect<AuthorizationSnapshot, DomainError> =>
  Effect.gen(function* () {
    const enabledModules = new Set(
      env.ENABLED_MODULES?.split(",")
        .map((m) => m.trim())
        .filter(Boolean) ?? [],
    );
    const tenantId = selection.tenantId ?? actor?.keyTenantId;
    if (actor?.keyTenantId && tenantId && actor.keyTenantId !== tenantId) {
      return yield* failure(
        "forbidden",
        "This API key belongs to another organization.",
      );
    }
    const workspaceId = selection.workspaceId;

    let membershipRoles: ReadonlySet<string> | undefined;
    let workspaceAuthorized = false;
    if (actor && tenantId) {
      const membership = yield* authorize(env, actor, tenantId);
      membershipRoles = new Set(
        membership.role.split(",").map((role) => role.trim()),
      );
      if (workspaceId) {
        yield* authorizeWorkspace(env, actor, tenantId, workspaceId, membership);
        workspaceAuthorized = true;
      }
    }

    const isSystemAdmin =
      actor && options.checkSystemAdmin
        ? yield* systemAdministrator(env, actor)
        : false;

    return {
      enabledModules,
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
  env: EdgeEnv,
  actor: Actor | undefined,
  operation: OperationContract,
  selection: Selection,
): Effect.Effect<"allowed" | "requires_context", DomainError> =>
  Effect.gen(function* () {
    const enabledModules = new Set(
      env.ENABLED_MODULES?.split(",")
        .map((m) => m.trim())
        .filter(Boolean) ?? [],
    );
    if (operation.module && !enabledModules.has(operation.module)) {
      return yield* failure("not_found", "This module is not enabled.");
    }
    if (
      actor?.credential &&
      !operation.protocol &&
      !grantAllows(actor.permissions ?? [], operation)
    ) {
      return yield* failure("forbidden", "This credential does not permit this operation.");
    }
    if (operation.access === "public") return "allowed" as const;
    if (!actor) {
      return yield* failure("unauthorized", "Please sign in to continue.");
    }
    if (
      actor.keyTenantId &&
      !operation.protocol &&
      !operation.path.includes(":tenantId")
    ) {
      return yield* failure(
          "forbidden",
          "Organization keys require an organization-scoped operation.",
        );
    }
    const tenantId = selection.tenantId ?? actor.keyTenantId;
    if (actor.keyTenantId && tenantId && actor.keyTenantId !== tenantId) {
      return yield* failure("forbidden", "This API key belongs to another organization.");
    }
    const snapshot = yield* resolveAuthorizationSnapshot(
      env,
      actor,
      selection,
      { checkSystemAdmin: operation.access === "systemAdmin" },
    );
    const decision = evaluateOperationAccess(snapshot, operation);
    if (!decision.allowed) return yield* decision.error;
    return decision.status;
  });
