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
  grants.includes(`op:${operation.id}`) || grants.includes(scopeFor(operation));

const isPreset = (grant: string): boolean =>
  grant === "api:read" || grant === "api:write";

/** A grant is a preset, or `op:` and the id of an operation. */
export const isGrant = (
  grant: string,
  catalog: readonly GrantOperation[],
): boolean =>
  isPreset(grant) ||
  catalog.some((operation) => grant === `op:${operation.id}`);

/**
 * Whether a credential with the grants in `parent` may give out those in `child`. A list of
 * operations never includes a preset, which also covers operations that do not exist yet.
 */
export const canDelegate = (
  parent: readonly string[],
  child: readonly string[],
  catalog: readonly GrantOperation[],
): boolean =>
  child.every((grant) =>
    isPreset(grant)
      ? parent.includes(grant)
      : catalog.some(
          (operation) =>
            grant === `op:${operation.id}` && grantAllows(parent, operation),
        ),
  );
