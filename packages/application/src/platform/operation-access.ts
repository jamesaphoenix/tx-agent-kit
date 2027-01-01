import type { Actor, AppEnv } from "@tx-agent-kit/runtime";
import { failure, type DomainError, type DomainErrorCode } from "@tx-agent-kit/runtime/errors";
import type { OperationContract } from "./contract";
import { grantAllows } from "./policy";

/** What the access rules need to know about a caller. */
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

const refuse = (code: DomainErrorCode, message: string): AccessDecision => ({
  allowed: false,
  error: failure(code, message),
});

/** The optional modules this deployment has switched on. */
export const enabledModules = (
  env: Pick<AppEnv, "ENABLED_MODULES">,
): ReadonlySet<string> =>
  new Set(
    env.ENABLED_MODULES?.split(",")
      .map((name) => name.trim())
      .filter(Boolean),
  );

/**
 * The rules that need nothing from the database. Undefined means membership decides. Asked first, so
 * a refusal costs no query and a public operation works for people outside the organization.
 */
export const evaluateCallerAccess = (
  caller: Pick<AuthorizationSnapshot, "enabledModules" | "actor">,
  operation: OperationContract,
): AccessDecision | undefined => {
  const { actor } = caller;
  if (operation.module && !caller.enabledModules.has(operation.module))
    return refuse("module_disabled", "This module is not enabled.");
  if (
    actor?.credential &&
    !operation.protocol &&
    !grantAllows(actor.permissions ?? [], operation)
  )
    return refuse("forbidden", "This credential does not permit this operation.");
  if (operation.access === "public") return { allowed: true, status: "allowed" };
  if (!actor) return refuse("unauthorized", "Please sign in to continue.");
  if (
    actor.keyTenantId &&
    !operation.protocol &&
    !operation.path.includes(":tenantId")
  )
    return refuse(
      "forbidden",
      "Organization keys require an organization-scoped operation.",
    );
  return undefined;
};

const evaluateTenantAccess = (
  snapshot: AuthorizationSnapshot,
  operation: OperationContract,
): AccessDecision | undefined => {
  const { workspaceId, membershipRoles: roles } = snapshot;
  const { access } = operation;
  const needsAdmin = access === "admin" || access === "owner";
  if (!roles || (needsAdmin && !roles.has("admin") && !roles.has("owner")))
    return refuse("forbidden", "Organization membership or role required");
  if (access === "owner" && !roles.has("owner"))
    return refuse("forbidden", "Organization owner access required.");
  if (workspaceId && !snapshot.workspaceAuthorized)
    return refuse("forbidden", "You are not assigned to this workspace.");
  return undefined;
};

/**
 * Every access rule, used both to list what a caller may do and to check each call. `authorize` in
 * context.ts already refused a key from another organization when it looked up the membership.
 */
export const evaluateOperationAccess = (
  snapshot: AuthorizationSnapshot,
  operation: OperationContract,
): AccessDecision => {
  const decided = evaluateCallerAccess(snapshot, operation);
  if (decided) return decided;
  const { tenantId, workspaceId } = snapshot;
  const { access, path } = operation;
  if (access === "systemAdmin" && !snapshot.isSystemAdmin)
    return refuse("forbidden", "Product administrator access required.");
  if (tenantId) {
    const denied = evaluateTenantAccess(snapshot, operation);
    if (denied) return denied;
  }
  const needsTenant =
    access === "admin" || access === "owner" || access === "member" || workspaceId;
  const needsWorkspace = path.includes(":workspaceId");
  const missing = (needsTenant && !tenantId) || (needsWorkspace && !workspaceId);
  return { allowed: true, status: missing ? "requires_context" : "allowed" };
};
