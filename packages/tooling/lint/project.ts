import { Context } from "effect";
import ts from "typescript";
import { TABLE_FACTORIES } from "./context.mjs";
import { collectModuleReferences } from "./internal-tables";
export type TableDeclaration = {
  name: string;
  owner: string | undefined;
  path: string;
};

const SCHEMA_MODULES = new Set([
  "drizzle-orm/sqlite-core",
  "drizzle-orm/pg-core",
  "@tx-agent-kit/runtime/schema",
]);

function recordSchemaNamedBindings(
  bindings: ts.NamedImportBindings | undefined,
  factories: Set<string>,
  namespaces: Set<string>,
): void {
  if (!bindings) return;
  if (ts.isNamespaceImport(bindings)) {
    namespaces.add(bindings.name.text);
    return;
  }
  for (const binding of bindings.elements) {
    if (TABLE_FACTORIES.includes((binding.propertyName ?? binding.name).text)) {
      factories.add(binding.name.text);
    }
  }
}

function collectSchemaFactoryImports(source: ts.SourceFile) {
  const factories = new Set<string>();
  const namespaces = new Set<string>();
  for (const node of source.statements) {
    if (
      !ts.isImportDeclaration(node) ||
      !ts.isStringLiteral(node.moduleSpecifier) ||
      !SCHEMA_MODULES.has(node.moduleSpecifier.text)
    )
      continue;
    recordSchemaNamedBindings(
      node.importClause?.namedBindings,
      factories,
      namespaces,
    );
  }
  return { factories, namespaces };
}

function isSchemaTableFactoryCall(
  expr: ts.Expression,
  factories: ReadonlySet<string>,
  namespaces: ReadonlySet<string>,
): boolean {
  if (ts.isIdentifier(expr)) return factories.has(expr.text);
  if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    namespaces.has(expr.expression.text)
  ) {
    return TABLE_FACTORIES.includes(expr.name.text);
  }
  return (
    ts.isElementAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    namespaces.has(expr.expression.text) &&
    ts.isStringLiteral(expr.argumentExpression) &&
    TABLE_FACTORIES.includes(expr.argumentExpression.text)
  );
}

/** Read only domain schemas for the project-wide ownership comparison. */
export const schemaTables = (
  path: string,
  content: string,
): TableDeclaration[] => {
  const source = ts.createSourceFile(
    path,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const owner = /^packages\/domains\/([^/]+)\//.exec(path)?.[1];
  const { factories, namespaces } = collectSchemaFactoryImports(source);
  const tables: TableDeclaration[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      isSchemaTableFactoryCall(node.expression, factories, namespaces)
    ) {
      const name = node.arguments[0];
      if (name && ts.isStringLiteral(name)) {
        tables.push({ name: name.text, owner, path });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return tables;
};
export const checkOwnership = (
  tables: readonly TableDeclaration[],
  registered: readonly { name: string; owner: string }[],
) => {
  const failures: string[] = [],
    owners = new Map<string, string>();
  for (const table of registered) {
    if (owners.has(table.name))
      failures.push(`Duplicate table ownership: ${table.name}`);
    owners.set(table.name, table.owner);
  }
  const declarations = new Set<string>();
  for (const table of tables) {
    if (declarations.has(table.name))
      failures.push(`${table.path}: duplicate table declaration ${table.name}`);
    declarations.add(table.name);
    if (!owners.has(table.name))
      failures.push(`${table.path}: unregistered table ${table.name}`);
    else if (owners.get(table.name) !== table.owner)
      failures.push(
        `${table.path}: table ${table.name} registered to wrong domain ${owners.get(table.name)}`,
      );
  }
  for (const name of owners.keys())
    if (!declarations.has(name))
      failures.push(`Registered table has no domain declaration: ${name}`);
  return failures;
};

/** Check declared workspace dependencies, including schema-only edges. */
export const checkDependencyCycles = (
  graph: Readonly<Record<string, readonly string[]>>,
) => {
  const failures: string[] = [],
    visited = new Set<string>(),
    active: string[] = [];
  const visit = (name: string) => {
    if (active.includes(name)) {
      failures.push(
        `Circular package dependency: ${[...active.slice(active.indexOf(name)), name].join(" -> ")}`,
      );
      return;
    }
    if (visited.has(name)) return;
    active.push(name);
    for (const dependency of graph[name] ?? [])
      if (dependency in graph) visit(dependency);
    active.pop();
    visited.add(name);
  };
  for (const name of Object.keys(graph)) visit(name);
  return failures;
};

/** `@domains/<folder>` tells a reader of any import which folder the code came from. */
export const checkDomainNames = (
  packages: readonly { readonly directory: string; readonly name: string }[],
) =>
  packages.flatMap(({ directory, name }) => {
    const folder = /^packages\/domains\/([^/]+)$/.exec(directory)?.[1];
    if (folder === undefined)
      return name.startsWith("@domains/")
        ? [`Only packages/domains may use the @domains scope: ${directory} is ${name}`]
        : [];
    return name === `@domains/${folder}`
      ? []
      : [`${directory} must be named @domains/${folder}, not ${name}`];
  });

/** An app that could reach a domain's service would skip the checks that come with an operation. */
export const checkApplicationEntry = <Exported>(
  entry: Readonly<Record<string, Exported>>,
) =>
  Object.entries(entry).flatMap(([name, value]) =>
    Context.isKey(value) && value.key.startsWith("@domains/")
      ? [
          `@tx-agent-kit/application exports ${name}, the service of a domain. Add an operation or a workflow for what the app needs, and export that`,
        ]
      : [],
  );

/**
 * A domain's operations live in the feature folder with the domain's name, so anyone who knows the
 * domain can find them. Extra feature folders are fine. Paths are relative to the features folder.
 */
export const checkFeatureFolders = (
  files: readonly { readonly path: string; readonly content: string }[],
) => {
  const folders = new Set(files.map(({ path }) => path.split("/")[0]));
  const missing = new Map<string, Set<string>>();
  for (const { path, content } of files)
    for (const { specifier } of collectModuleReferences(path, content)) {
      const domain = /^@domains\/([^/]+)/.exec(specifier)?.[1];
      if (domain !== undefined && !folders.has(domain))
        missing.set(domain, (missing.get(domain) ?? new Set<string>()).add(path));
    }
  return [...missing].map(
    ([domain, paths]) =>
      `packages/application/src/features/${domain} is missing. Features import @domains/${domain}, so move its operations into a folder with that name, or rename the folder that holds them. Imported by: ${[...paths].join(", ")}`,
  );
};
