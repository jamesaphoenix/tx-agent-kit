const actions = ["list", "get", "create", "update", "remove"] as const;
const methods = {
  list: "GET",
  get: "GET",
  create: "POST",
  update: "PATCH",
  remove: "DELETE",
} as const satisfies Record<(typeof actions)[number], string>;
export function checkCrudContracts(
  operations: readonly {
    id: string;
    method: string;
    kind: string;
    resource?: string;
    action?: string;
  }[],
  resources: readonly {
    name: string;
    operations: Readonly<Record<keyof typeof methods, string>>;
  }[],
) {
  const failures: string[] = [],
    names = new Set<string>();
  for (const resource of resources) {
    if (names.has(resource.name))
      failures.push(`Duplicate CRUD resource: ${resource.name}`);
    names.add(resource.name);
    for (const action of actions) {
      const id = resource.operations[action],
        operation = operations.find((o) => o.id === id);
      if (!operation)
        failures.push(
          `${resource.name}: missing CRUD ${action} operation ${id}`,
        );
      else {
        if (operation.method !== methods[action])
          failures.push(
            `${resource.name}.${action}: expected ${methods[action]}`,
          );
        if (
          operation.kind !== "crud" ||
          operation.resource !== resource.name ||
          operation.action !== action
        )
          failures.push(
            `${resource.name}.${action}: incompatible CRUD metadata`,
          );
      }
    }
  }
  for (const operation of operations)
    if (
      operation.kind === "crud" &&
      !resources.some(
        (r) =>
          r.name === operation.resource &&
          Object.values(r.operations).includes(operation.id),
      )
    )
      failures.push(
        `${operation.id}: CRUD operation has no resource registration`,
      );
  return failures;
}
