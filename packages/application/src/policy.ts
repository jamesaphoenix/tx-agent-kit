/** Exposure is a product interface decision, never proof of caller identity. */
export type Surface = "api" | "sdk" | "cli" | "mcp";
export type Access =
  "public" | "user" | "member" | "admin" | "owner" | "systemAdmin";
export interface Effects {
  readonly readOnly: boolean;
  readonly billable: boolean;
  readonly destructive: boolean;
  readonly idempotent: boolean;
}
export interface Exposure {
  /** Excluded surfaces carry the reason; absence means exposed. */
  readonly surfaces?: Partial<Record<Surface, string>>;
  readonly protocol?: string;
}
export interface GrantOperation {
  readonly id: string;
  readonly effects: Effects;
}
export const scopeFor = (
  operation: GrantOperation,
): "api:read" | "api:write" =>
  operation.effects.readOnly && !operation.effects.billable
    ? "api:read"
    : "api:write";
export const exposed = (operation: Exposure, surface: Surface): boolean =>
  !operation.surfaces?.[surface] &&
  (surface === "api" || (!operation.protocol && !operation.surfaces?.api));
export const grantAllows = (
  grants: readonly string[],
  operation: GrantOperation,
): boolean =>
  grants.includes(`op:${operation.id}`) ||
  grants.includes(operation.id) ||
  grants.includes(scopeFor(operation));
export const normalizeGrants = (
  grants: readonly string[],
  catalog: readonly GrantOperation[],
): string[] => [
  ...new Set(
    grants.flatMap((grant) => {
      if (grant === "api:read" || grant === "api:write") return [grant];
      const id = grant.startsWith("op:") ? grant.slice(3) : grant;
      return catalog.some((op) => op.id === id) ? [`op:${id}`] : [];
    }),
  ),
];
/** Symbolic subset: current explicit grants never imply authority over future operations. */
export const canDelegate = (
  parent: readonly string[],
  child: readonly string[],
  catalog: readonly GrantOperation[],
): boolean =>
  child.every((grant) => {
    if (grant === "api:read" || grant === "api:write")
      return parent.includes(grant);
    const id = grant.startsWith("op:") ? grant.slice(3) : grant;
    const operation = catalog.find((op) => op.id === id);
    return operation !== undefined && grantAllows(parent, operation);
  });
