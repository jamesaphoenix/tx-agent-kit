import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { TABLE_FACTORIES, repositoryRoot } from "./context.mjs";
import {
  createFsModuleResolver,
  factoryNames,
  findTestFactoriesObjectLiteral,
} from "./factories";

export interface DiscoveredColumn {
  readonly property: string;
  readonly sqlName: string;
  readonly notNull: boolean;
  readonly hasDefault: boolean;
  readonly primaryKey: boolean;
  readonly references: boolean;
}

export interface DiscoveredTable {
  readonly owner: string;
  readonly symbol: string;
  readonly sqlName: string;
  readonly schemaFile: "schema" | "schema.internal";
  readonly path: string;
  readonly requiredColumns: readonly string[];
}

export interface SyncFactoriesResult {
  readonly missing: readonly DiscoveredTable[];
  readonly updatedFiles: readonly string[];
}

interface SchemaTableBindings {
  readonly factories: ReadonlySet<string>;
  readonly namespaces: ReadonlySet<string>;
}

interface PlannedFactoryAddition {
  readonly table: DiscoveredTable;
  readonly factoryName: string;
  readonly declaration: string;
}

const SCHEMA_MODULES = new Set([
  "drizzle-orm/sqlite-core",
  "drizzle-orm/pg-core",
  "@tx-agent-kit/runtime/schema",
]);

const DEFAULT_CHAIN_METHODS = new Set([
  "default",
  "defaultNow",
  "defaultRandom",
  "$default",
  "$defaultFn",
]);

/**
 * Infer required explicit FK / ownership columns for a table factory.
 * Columns must be non-null with no database default and represent a tenant
 * owner, explicit foreign key (`.references(...)`), or `*Id` reference column.
 */
export function inferRequiredColumns(
  columns: readonly DiscoveredColumn[],
): string[] {
  return columns
    .filter(
      (column) =>
        (column.notNull || column.primaryKey) &&
        !column.hasDefault &&
        (column.property === "tenantId" ||
          column.references ||
          (column.property.endsWith("Id") && column.property !== "id")),
    )
    .map((column) => column.property);
}

function analyzeColumnExpression(
  property: string,
  expression: ts.Expression,
  compositePkCols: ReadonlySet<string>,
): DiscoveredColumn {
  const isCompositePk = compositePkCols.has(property);
  const state = {
    notNull: isCompositePk,
    hasDefault: false,
    primaryKey: isCompositePk,
    references: false,
    sqlName: property,
  };

  let current: ts.Expression = expression;
  while (ts.isCallExpression(current)) {
    const callee = current.expression;
    if (ts.isPropertyAccessExpression(callee)) {
      const method = callee.name.text;
      if (method === "notNull") state.notNull = true;
      else if (method === "primaryKey") {
        state.primaryKey = true;
        state.notNull = true;
      } else if (method === "references") {
        state.references = true;
      } else if (DEFAULT_CHAIN_METHODS.has(method)) {
        state.hasDefault = true;
      }
      current = callee.expression;
      continue;
    }
    const firstArg = current.arguments[0];
    if (firstArg && ts.isStringLiteral(firstArg)) {
      state.sqlName = firstArg.text;
    }
    break;
  }

  return { property, ...state };
}

function isPrimaryKeyCall(node: ts.CallExpression): boolean {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return callee.text === "primaryKey";
  return (
    ts.isPropertyAccessExpression(callee) && callee.name.text === "primaryKey"
  );
}

function collectPrimaryKeyCallColumns(
  call: ts.CallExpression,
  columns: Set<string>,
): void {
  const arg = call.arguments[0];
  if (!arg || !ts.isObjectLiteralExpression(arg)) return;
  for (const prop of arg.properties) {
    if (
      !ts.isPropertyAssignment(prop) ||
      !ts.isIdentifier(prop.name) ||
      prop.name.text !== "columns" ||
      !ts.isArrayLiteralExpression(prop.initializer)
    ) {
      continue;
    }
    for (const element of prop.initializer.elements) {
      if (ts.isPropertyAccessExpression(element)) {
        columns.add(element.name.text);
      }
    }
  }
}

function collectCompositePrimaryKeyColumns(
  extraConfigArg: ts.Expression | undefined,
): Set<string> {
  const columns = new Set<string>();
  if (!extraConfigArg) return columns;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && isPrimaryKeyCall(node)) {
      collectPrimaryKeyCallColumns(node, columns);
    }
    ts.forEachChild(node, visit);
  };
  visit(extraConfigArg);
  return columns;
}

function recordSchemaBindings(
  bindings: ts.NamedImportBindings | undefined,
  factories: Set<string>,
  namespaces: Set<string>,
): void {
  if (!bindings) return;
  if (ts.isNamespaceImport(bindings)) {
    namespaces.add(bindings.name.text);
    return;
  }
  for (const element of bindings.elements) {
    const imported = (element.propertyName ?? element.name).text;
    if (TABLE_FACTORIES.includes(imported)) {
      factories.add(element.name.text);
    }
  }
}

function collectSchemaTableBindings(
  source: ts.SourceFile,
): SchemaTableBindings {
  const factories = new Set<string>();
  const namespaces = new Set<string>();

  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !SCHEMA_MODULES.has(statement.moduleSpecifier.text)
    ) {
      continue;
    }
    recordSchemaBindings(
      statement.importClause?.namedBindings,
      factories,
      namespaces,
    );
  }
  return { factories, namespaces };
}

function isTableCallExpression(
  expr: ts.CallExpression,
  bindings: SchemaTableBindings,
): boolean {
  const callee = expr.expression;
  if (ts.isIdentifier(callee)) return bindings.factories.has(callee.text);
  if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    bindings.namespaces.has(callee.expression.text)
  ) {
    return TABLE_FACTORIES.includes(callee.name.text);
  }
  return (
    ts.isElementAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    bindings.namespaces.has(callee.expression.text) &&
    ts.isStringLiteral(callee.argumentExpression) &&
    TABLE_FACTORIES.includes(callee.argumentExpression.text)
  );
}

function columnPropertyKey(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return undefined;
}

function parseTableColumns(
  columnsArg: ts.Expression | undefined,
  compositePkCols: ReadonlySet<string>,
): DiscoveredColumn[] {
  if (!columnsArg || !ts.isObjectLiteralExpression(columnsArg)) return [];
  const parsedColumns: DiscoveredColumn[] = [];
  for (const prop of columnsArg.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const colKey = columnPropertyKey(prop.name);
    if (!colKey) continue;
    parsedColumns.push(
      analyzeColumnExpression(colKey, prop.initializer, compositePkCols),
    );
  }
  return parsedColumns;
}

function discoverDeclarationTable(
  declaration: ts.VariableDeclaration,
  bindings: SchemaTableBindings,
  meta: {
    readonly owner: string;
    readonly schemaFile: "schema" | "schema.internal";
    readonly path: string;
  },
): DiscoveredTable | undefined {
  if (
    !ts.isIdentifier(declaration.name) ||
    !declaration.initializer ||
    !ts.isCallExpression(declaration.initializer) ||
    !isTableCallExpression(declaration.initializer, bindings)
  ) {
    return undefined;
  }
  const call = declaration.initializer;
  const nameArg = call.arguments[0];
  if (!nameArg || !ts.isStringLiteral(nameArg)) return undefined;
  const compositePkCols = collectCompositePrimaryKeyColumns(call.arguments[2]);
  const parsedColumns = parseTableColumns(call.arguments[1], compositePkCols);
  return {
    owner: meta.owner,
    symbol: declaration.name.text,
    sqlName: nameArg.text,
    schemaFile: meta.schemaFile,
    path: meta.path,
    requiredColumns: inferRequiredColumns(parsedColumns),
  };
}

/**
 * Parse a domain schema file (`schema.ts` or `schema.internal.ts`) to discover
 * every exported Drizzle table symbol, SQL name, and inferred required columns.
 */
export function parseSchemaTableSpecs(
  path: string,
  content: string,
): DiscoveredTable[] {
  const owner = /^packages\/domains\/([^/]+)\//.exec(path)?.[1];
  if (!owner) return [];
  const schemaFile: "schema" | "schema.internal" = path.endsWith(
    "/schema.internal.ts",
  )
    ? "schema.internal"
    : "schema";

  const source = ts.createSourceFile(
    path,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const bindings = collectSchemaTableBindings(source);
  const meta = { owner, schemaFile, path };
  const discovered: DiscoveredTable[] = [];

  for (const statement of source.statements) {
    if (
      !ts.isVariableStatement(statement) ||
      !statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      continue;
    }
    for (const declaration of statement.declarationList.declarations) {
      const table = discoverDeclarationTable(declaration, bindings, meta);
      if (table) discovered.push(table);
    }
  }
  return discovered;
}

function toPascalCase(identifier: string): string {
  return identifier
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

function formatFactoryDeclaration(
  table: DiscoveredTable,
  factoryName: string,
): string {
  if (table.requiredColumns.length > 0) {
    const requiredList = table.requiredColumns
      .map((col) => JSON.stringify(col))
      .join(", ");
    return `export const ${factoryName} = makeTableFactory(${table.symbol}, { required: [${requiredList}] });`;
  }
  return `export const ${factoryName} = makeTableFactory(${table.symbol});`;
}

function collectDeclaredNames(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) names.add(decl.name.text);
      }
    } else if (ts.isFunctionDeclaration(statement) && statement.name) {
      names.add(statement.name.text);
    }
  }
  return names;
}

function ensureNamedImports(
  content: string,
  moduleSpecifier: string,
  symbols: readonly string[],
): string {
  if (symbols.length === 0) return content;
  const source = ts.createSourceFile(
    "testing.ts",
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  let targetImport: ts.ImportDeclaration | undefined;
  let lastImportEnd = 0;

  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    lastImportEnd = statement.end;
    if (
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === moduleSpecifier
    ) {
      targetImport = statement;
    }
  }

  if (
    targetImport?.importClause?.namedBindings &&
    ts.isNamedImports(targetImport.importClause.namedBindings)
  ) {
    const bindings = targetImport.importClause.namedBindings;
    const existing = new Set(
      bindings.elements.map((el) => (el.propertyName ?? el.name).text),
    );
    const toAdd = symbols.filter((s) => !existing.has(s));
    if (toAdd.length === 0) return content;
    const lastElement = bindings.elements.at(-1);
    if (lastElement) {
      return (
        content.slice(0, lastElement.end) +
        `, ${toAdd.join(", ")}` +
        content.slice(lastElement.end)
      );
    }
    const closeBracePos = bindings.end - 1;
    return (
      content.slice(0, closeBracePos) +
      ` ${toAdd.join(", ")} ` +
      content.slice(closeBracePos)
    );
  }

  const importLine = `import { ${symbols.join(", ")} } from ${JSON.stringify(moduleSpecifier)};`;
  if (lastImportEnd > 0) {
    return (
      content.slice(0, lastImportEnd) +
      `\n${importLine}` +
      content.slice(lastImportEnd)
    );
  }
  const leadingCommentEnd = content.startsWith("//")
    ? content.indexOf("\n") + 1
    : 0;
  return (
    content.slice(0, leadingCommentEnd) +
    `${importLine}\n` +
    content.slice(leadingCommentEnd)
  );
}

function renderNewTestingFile(
  missingTables: readonly DiscoveredTable[],
): string {
  const publicSymbols = missingTables
    .filter((t) => t.schemaFile === "schema")
    .map((t) => t.symbol);
  const internalSymbols = missingTables
    .filter((t) => t.schemaFile === "schema.internal")
    .map((t) => t.symbol);
  const lines: string[] = [
    "// Test-only row builders. References are explicit; defaults never create related rows.",
    'import { makeTableFactory } from "@tx-agent-kit/testing";',
  ];
  if (publicSymbols.length > 0) {
    lines.push(`import { ${publicSymbols.join(", ")} } from "./schema";`);
  }
  if (internalSymbols.length > 0) {
    lines.push(
      `import { ${internalSymbols.join(", ")} } from "./schema.internal";`,
    );
  }
  lines.push("");
  const entries: string[] = [];
  for (const table of missingTables) {
    const factoryName = `create${toPascalCase(table.symbol)}Factory`;
    lines.push(formatFactoryDeclaration(table, factoryName));
    entries.push(`  ${JSON.stringify(table.sqlName)}: ${factoryName},`);
  }
  lines.push("", "export const testFactories = {", ...entries, "} as const;", "");
  return lines.join("\n");
}

function planFactoryAdditions(
  source: ts.SourceFile,
  missingTables: readonly DiscoveredTable[],
): PlannedFactoryAddition[] {
  const existingDecls = collectDeclaredNames(source);
  const additions: PlannedFactoryAddition[] = [];
  for (const table of missingTables) {
    const preferred = `create${toPascalCase(table.symbol)}Factory`;
    const factoryName = existingDecls.has(preferred)
      ? `create${toPascalCase(table.sqlName)}Factory`
      : preferred;
    existingDecls.add(factoryName);
    additions.push({
      table,
      factoryName,
      declaration: formatFactoryDeclaration(table, factoryName),
    });
  }
  return additions;
}

function insertEntriesIntoTestFactories(
  updated: string,
  source: ts.SourceFile,
  obj: ts.ObjectLiteralExpression,
  additions: readonly PlannedFactoryAddition[],
): string {
  const closeBrace = obj.end - 1;
  const beforeClose = updated.slice(obj.getStart(source), closeBrace);
  const isMultiline = beforeClose.includes("\n");
  const trimmedBeforeClose = beforeClose.trimEnd();
  const needsComma =
    obj.properties.length > 0 && !trimmedBeforeClose.endsWith(",");

  const entryText = additions
    .map((a) => `${JSON.stringify(a.table.sqlName)}: ${a.factoryName}`)
    .join(isMultiline ? ",\n  " : ", ");
  const insertion = isMultiline
    ? `${needsComma ? "," : ""}\n  ${entryText},\n`
    : `${needsComma ? ", " : ""}${entryText}`;
  const insertPos = isMultiline
    ? obj.getStart(source) + trimmedBeforeClose.length
    : closeBrace;

  return updated.slice(0, insertPos) + insertion + updated.slice(closeBrace);
}

function insertDeclarationsBeforeTestFactories(
  updated: string,
  additions: readonly PlannedFactoryAddition[],
): string {
  const reparsed = ts.createSourceFile(
    "testing.ts",
    updated,
    ts.ScriptTarget.Latest,
    true,
  );
  const targetStatement = reparsed.statements.find(
    (stmt) =>
      ts.isVariableStatement(stmt) &&
      stmt.declarationList.declarations.some(
        (decl) =>
          ts.isIdentifier(decl.name) && decl.name.text === "testFactories",
      ),
  );
  const declBlock = `${additions.map((a) => a.declaration).join("\n")}\n`;
  if (targetStatement) {
    const stmtStart = targetStatement.getStart(reparsed);
    return updated.slice(0, stmtStart) + declBlock + updated.slice(stmtStart);
  }
  const trailing = updated.endsWith("\n") ? "" : "\n";
  return `${updated}${trailing}${declBlock}`;
}

/**
 * Produce updated `src/testing.ts` source registering every missing table via
 * `makeTableFactory(table, { required: [...] })` inside `testFactories`.
 */
export function buildFactoryFileUpdate(
  existingContent: string | undefined,
  missingTables: readonly DiscoveredTable[],
): string {
  if (missingTables.length === 0) return existingContent ?? "";
  if (existingContent === undefined) return renderNewTestingFile(missingTables);

  const publicSymbols = missingTables
    .filter((t) => t.schemaFile === "schema")
    .map((t) => t.symbol);
  const internalSymbols = missingTables
    .filter((t) => t.schemaFile === "schema.internal")
    .map((t) => t.symbol);
  const withTestingImport = ensureNamedImports(
    existingContent,
    "@tx-agent-kit/testing",
    ["makeTableFactory"],
  );
  const withPublicImport = ensureNamedImports(
    withTestingImport,
    "./schema",
    publicSymbols,
  );
  const updated = ensureNamedImports(
    withPublicImport,
    "./schema.internal",
    internalSymbols,
  );

  const source = ts.createSourceFile(
    "testing.ts",
    updated,
    ts.ScriptTarget.Latest,
    true,
  );
  const additions = planFactoryAdditions(source, missingTables);
  const obj = findTestFactoriesObjectLiteral(source);
  if (!obj) {
    const declarationsBlock = additions.map((a) => a.declaration).join("\n");
    const entriesBlock = additions
      .map((a) => `  ${JSON.stringify(a.table.sqlName)}: ${a.factoryName},`)
      .join("\n");
    const trailing = updated.endsWith("\n") ? "" : "\n";
    return `${updated}${trailing}${declarationsBlock}\nexport const testFactories = {\n${entriesBlock}\n} as const;\n`;
  }

  // Insert entries into `testFactories` first (higher offset), then declarations before it.
  const withEntries = insertEntriesIntoTestFactories(
    updated,
    source,
    obj,
    additions,
  );
  return insertDeclarationsBeforeTestFactories(withEntries, additions);
}

async function readDomainTables(
  root: string,
  owner: string,
): Promise<DiscoveredTable[]> {
  const tables: DiscoveredTable[] = [];
  for (const file of ["schema.ts", "schema.internal.ts"] as const) {
    const relPath = `packages/domains/${owner}/src/${file}`;
    const absPath = join(root, relPath);
    if (!existsSync(absPath)) continue;
    const content = await readFile(absPath, "utf8");
    tables.push(...parseSchemaTableSpecs(relPath, content));
  }
  return tables;
}

async function syncDomainFactories(
  root: string,
  owner: string,
  fix: boolean,
): Promise<{
  readonly missing: readonly DiscoveredTable[];
  readonly updatedFile: string | undefined;
}> {
  const tables = await readDomainTables(root, owner);
  if (tables.length === 0) return { missing: [], updatedFile: undefined };

  const testingRel = `packages/domains/${owner}/src/testing.ts`;
  const testingAbs = join(root, testingRel);
  const existingContent = existsSync(testingAbs)
    ? await readFile(testingAbs, "utf8")
    : undefined;
  const registered = new Set(
    existingContent !== undefined
      ? factoryNames(existingContent, createFsModuleResolver(testingAbs))
      : [],
  );

  const domainMissing = tables.filter((t) => !registered.has(t.sqlName));
  if (domainMissing.length === 0) {
    return { missing: [], updatedFile: undefined };
  }
  if (!fix) return { missing: domainMissing, updatedFile: undefined };

  const nextContent = buildFactoryFileUpdate(existingContent, domainMissing);
  await writeFile(testingAbs, nextContent, "utf8");
  return { missing: domainMissing, updatedFile: testingRel };
}

/**
 * Inspect every domain's `src/schema.ts` and `src/schema.internal.ts` against
 * its `src/testing.ts` `testFactories` registry. When `options.fix` is true,
 * scaffolds missing `makeTableFactory(...)` entries automatically.
 */
export async function syncFactories(
  root: string,
  options?: { readonly fix?: boolean },
): Promise<SyncFactoriesResult> {
  const domainsDir = join(root, "packages/domains");
  const domains = existsSync(domainsDir)
    ? (await readdir(domainsDir, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    : [];

  const missing: DiscoveredTable[] = [];
  const updatedFiles: string[] = [];

  for (const owner of domains) {
    const result = await syncDomainFactories(root, owner, Boolean(options?.fix));
    missing.push(...result.missing);
    if (result.updatedFile) updatedFiles.push(result.updatedFile);
  }

  return { missing, updatedFiles };
}

const isDirectRun =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const fix = process.argv.includes("--fix");
  const root = repositoryRoot(process.cwd());
  const result = await syncFactories(root, { fix });
  if (result.missing.length === 0) {
    console.log(
      "Test factories OK: every domain table has a registered factory.",
    );
  } else if (fix) {
    console.log(
      `Scaffolded ${result.missing.length} test ${result.missing.length === 1 ? "factory" : "factories"} across ${result.updatedFiles.length} ${result.updatedFiles.length === 1 ? "file" : "files"}:\n${result.updatedFiles.map((file) => `  - ${file}`).join("\n")}`,
    );
  } else {
    console.error(
      result.missing
        .map((table) => `Missing test factory: ${table.owner}.${table.sqlName}`)
        .join("\n") +
        "\nRun `pnpm exec tsx packages/tooling/lint/sync-factories.ts --fix` to scaffold missing factories.",
    );
    process.exitCode = 1;
  }
}
