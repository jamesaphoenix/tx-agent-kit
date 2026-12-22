import { AuthDirectory } from "@tx-agent-kit/auth";
import {
  failure,
  type Actor,
  type DomainError,
  type EdgeEnv,
} from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { authorize, authorizeWorkspace, inControl } from "./context";
import type { OperationContract } from "./platform/contract";
import { grantAllows } from "./policy";

export interface Selection {
  readonly tenantId?: string;
  readonly workspaceId?: string;
}

export interface AuthorizationSnapshot {
  readonly enabledModules: ReadonlySet<string>;
  readonly actor: Actor | undefined;
  readonly isSystemAdmin: boolean;
  readonly tenantId: string | undefined;
  readonly workspaceId: string | undefined;
  readonly membershipRoles: ReadonlySet<string> | undefined;
  readonly workspaceAuthorized: boolean;
}

export type AccessDecision =
  | { readonly allowed: true; readonly status: "allowed" | "requires_context" }
  | { readonly allowed: false; readonly error: DomainError };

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

/**
 * Pure in-memory access evaluation using pre-resolved actor/membership/workspace state.
 * Shared by both per-request operation authorization and capability discovery.
 */
export const evaluateOperationAccess = (
  snapshot: AuthorizationSnapshot,
  operation: OperationContract,
): AccessDecision => {
  const { actor, tenantId, workspaceId } = snapshot;
  if (operation.module && !snapshot.enabledModules.has(operation.module)) {
    return {
      allowed: false,
      error: failure("not_found", "This module is not enabled."),
    };
  }
  if (
    actor?.credential &&
    !operation.protocol &&
    !grantAllows(actor.permissions ?? [], operation)
  ) {
    return {
      allowed: false,
      error: failure(
        "forbidden",
        "This credential does not permit this operation.",
      ),
    };
  }
  if (operation.access === "public") {
    return { allowed: true, status: "allowed" };
  }
  if (!actor) {
    return {
      allowed: false,
      error: failure("unauthorized", "Please sign in to continue."),
    };
  }
  if (
    actor.keyTenantId &&
    !operation.protocol &&
    !operation.path.includes(":tenantId")
  ) {
    return {
      allowed: false,
      error: failure(
        "forbidden",
        "Organization keys require an organization-scoped operation.",
      ),
    };
  }
  if (actor.keyTenantId && tenantId && actor.keyTenantId !== tenantId) {
    return {
      allowed: false,
      error: failure("forbidden", "This API key belongs to another organization."),
    };
  }
  if (operation.access === "systemAdmin" && !snapshot.isSystemAdmin) {
    return {
      allowed: false,
      error: failure("forbidden", "Product administrator access required."),
    };
  }
  if (["member", "admin", "owner"].includes(operation.access) && !tenantId) {
    return { allowed: true, status: "requires_context" };
  }
  if (tenantId) {
    const roles = snapshot.membershipRoles;
    if (!roles) {
      return {
        allowed: false,
        error: failure("forbidden", "Organization membership or role required"),
      };
    }
    if (
      (operation.access === "admin" || operation.access === "owner") &&
      !(roles.has("owner") || roles.has("admin"))
    ) {
      return {
        allowed: false,
        error: failure("forbidden", "Organization membership or role required"),
      };
    }
    if (operation.access === "owner" && !roles.has("owner")) {
      return {
        allowed: false,
        error: failure("forbidden", "Organization owner access required."),
      };
    }
    if (workspaceId && !snapshot.workspaceAuthorized) {
      return {
        allowed: false,
        error: failure("forbidden", "You are not assigned to this workspace."),
      };
    }
  } else if (workspaceId) {
    return { allowed: true, status: "requires_context" };
  }
  if (operation.path.includes(":workspaceId") && !workspaceId) {
    return { allowed: true, status: "requires_context" };
  }
  return { allowed: true, status: "allowed" };
};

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
