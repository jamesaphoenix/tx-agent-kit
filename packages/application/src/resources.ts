/** Explicit UI resources. Internal tables and business actions are never exposed automatically. */
export interface CrudResource {
  name: string;
  label: string;
  scope: "organization" | "workspace";
  fields: readonly { name: string; type: "text" | "integer" | "boolean" }[];
  operations: Readonly<
    Record<"list" | "get" | "create" | "update" | "remove", string>
  >;
}
// scaffold:resource-imports
export const resources: readonly CrudResource[] = [
  // scaffold:resources
];
