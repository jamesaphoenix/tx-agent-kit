const methods = {
  list: "GET",
  get: "GET",
  create: "POST",
  update: "PATCH",
  remove: "DELETE",
} as const;
const actions = ["list", "get", "create", "update", "remove"] as const;

/** Scaffolded CRUD operations are named `<resource>_<action>`; business operations never are. */
const CRUD_ID = /_(?:list|get|create|update|remove)$/;

export function checkCrudContracts(
  operations: readonly { readonly id: string; readonly method: string }[],
  resources: readonly {
    readonly name: string;
    readonly operations: Readonly<Record<keyof typeof methods, string>>;
  }[],
) {
  const failures: string[] = [];
  const names = new Set<string>();
  for (const resource of resources) {
    if (names.has(resource.name)) failures.push(`Duplicate CRUD resource: ${resource.name}`);
    names.add(resource.name);
    for (const action of actions) {
      const id = resource.operations[action];
      const operation = operations.find((candidate) => candidate.id === id);
      if (!operation) {
        failures.push(`${resource.name}: missing CRUD ${action} operation ${id}`);
        continue;
      }
      if (operation.method !== methods[action])
        failures.push(`${resource.name}.${action}: expected ${methods[action]}`);
      if (!id.endsWith(`_${action}`))
        failures.push(`${resource.name}.${action}: ${id} is not named for its action`);
    }
  }
  const registered = new Set(resources.flatMap((resource) => Object.values(resource.operations)));
  for (const { id } of operations)
    if (CRUD_ID.test(id) && !registered.has(id))
      failures.push(`${id}: CRUD operation has no resource registration`);
  return failures;
}
