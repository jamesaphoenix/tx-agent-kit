import { failure, type Actor, type DomainError, type EdgeEnv } from "@tx-agent-kit/runtime";
import type { OperationContract } from "./contract";
import { grantAllows } from "./policy";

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

/** The optional modules this deployment has switched on. */
export const enabledModules = (
  env: Pick<EdgeEnv, "ENABLED_MODULES">,
): ReadonlySet<string> =>
  new Set(
    env.ENABLED_MODULES?.split(",")
      .map((name) => name.trim())
      .filter(Boolean),
  );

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
