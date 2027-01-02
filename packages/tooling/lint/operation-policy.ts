import type { Effects, Access, Surface } from "@tx-agent-kit/application";

export interface PolicyDeclaration {
  readonly id: string;
  readonly command: string;
  readonly method: string;
  readonly path: string;
  readonly effects: Effects;
  readonly access: Access;
  readonly protocol?: string;
  readonly surfaces?: Partial<Record<Surface, string>>;
}

function validateOperationRules(operation: PolicyDeclaration): string[] {
  const failures: string[] = [];
  if (!/^[A-Za-z][A-Za-z0-9_.-]*$/.test(operation.id)) {
    failures.push(`Operation id is not scope-safe: ${operation.id}`);
  }
  if (operation.effects.readOnly && operation.effects.destructive) {
    failures.push(
      `Read-only operation cannot be destructive: ${operation.id}`,
    );
  }
  if (operation.method === "DELETE" && !operation.effects.destructive) {
    failures.push(`Delete must be declared destructive: ${operation.id}`);
  }
  if (operation.access === "public" && operation.effects.billable) {
    failures.push(
      `Billable operations require an authenticated actor: ${operation.id}`,
    );
  }
  for (const reason of Object.values(operation.surfaces ?? {})) {
    if (!reason?.trim()) {
      failures.push(`Surface exclusion needs a reason: ${operation.id}`);
    }
  }
  return failures;
}

export function checkOperationPolicies(catalog: readonly PolicyDeclaration[]) {
  const failures: string[] = [];
  const ids = new Set<string>();
  const commands = new Set<string>();
  const routes = new Set<string>();

  for (const operation of catalog) {
    if (ids.has(operation.id)) {
      failures.push(`Duplicate operation id: ${operation.id}`);
    }
    ids.add(operation.id);
    if (commands.has(operation.command)) {
      failures.push(`Duplicate operation command: ${operation.command}`);
    }
    commands.add(operation.command);
    const route = `${operation.method} ${operation.path}`;
    if (routes.has(route)) {
      failures.push(`Duplicate operation route: ${route}`);
    }
    routes.add(route);
    failures.push(...validateOperationRules(operation));
  }
  return failures;
}
