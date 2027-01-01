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

type OperationDescriptor = {
  readonly id: string;
  readonly method: string;
};

type CrudResource = {
  readonly name: string;
  readonly operations: Readonly<Record<keyof typeof methods, string>>;
};

function validateCrudResource(
  resource: CrudResource,
  operationsById: ReadonlyMap<string, OperationDescriptor>,
): string[] {
  const failures: string[] = [];
  for (const action of actions) {
    const id = resource.operations[action];
    const operation = operationsById.get(id);
    if (!operation) {
      failures.push(`${resource.name}: missing CRUD ${action} operation ${id}`);
      continue;
    }
    if (operation.method !== methods[action]) {
      failures.push(`${resource.name}.${action}: expected ${methods[action]}`);
    }
    if (!id.endsWith(`_${action}`)) {
      failures.push(
        `${resource.name}.${action}: ${id} is not named for its action`,
      );
    }
  }
  return failures;
}

export function checkCrudContracts(
  operations: readonly OperationDescriptor[],
  resources: readonly CrudResource[],
) {
  const failures: string[] = [];
  const names = new Set<string>();
  const operationsById = new Map(
    operations.map((operation) => [operation.id, operation]),
  );

  for (const resource of resources) {
    if (names.has(resource.name)) {
      failures.push(`Duplicate CRUD resource: ${resource.name}`);
    }
    names.add(resource.name);
    failures.push(...validateCrudResource(resource, operationsById));
  }

  const registered = new Set(
    resources.flatMap((resource) => Object.values(resource.operations)),
  );
  for (const { id } of operations) {
    if (CRUD_ID.test(id) && !registered.has(id)) {
      failures.push(`${id}: CRUD operation has no resource registration`);
    }
  }
  return failures;
}
