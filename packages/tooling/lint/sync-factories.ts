import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { repositoryRoot } from "./context.mjs";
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

const SCHEMA_MODULES = new Set([
  "drizzle-orm/sqlite-core",
  "drizzle-orm/pg-core",
  "@tx-agent-kit/runtime/schema",
]);

const TABLE_FACTORY_NAMES = new Set(["sqliteTable", "pgTable", "table"]);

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
  let notNull = compositePkCols.has(property);
  let hasDefault = false;
  let primaryKey = compositePkCols.has(property);
  let references = false;
  let sqlName = property;

  let current: ts.Expression = expression;
  while (ts.isCallExpression(current)) {
    const callee = current.expression;
    if (ts.isPropertyAccessExpression(callee)) {
      const method = callee.name.text;
      if (method === "notNull") notNull = true;
      else if (method === "primaryKey") {
        primaryKey = true;
        notNull = true;
      } else if (method === "references") {
        references = true;
      } else if (DEFAULT_CHAIN_METHODS.has(method)) {
        hasDefault = true;
      }
      current = callee.expression;
      continue;
    }
    const firstArg = current.arguments[0];
    if (firstArg && ts.isStringLiteral(firstArg)) {
      sqlName = firstArg.text;
    }
    break;
  }

  return {
    property,
    sqlName,
    notNull,
    hasDefault,
    primaryKey,
    references,
  };
}

function collectCompositePrimaryKeyColumns(
  extraConfigArg: ts.Expression | undefined,
): Set<string> {
  const columns = new Set<string>();
  if (!extraConfigArg) return columns;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isPk =
        (ts.isIdentifier(callee) && callee.text === "primaryKey") ||
        (ts.isPropertyAccessExpression(callee) &&
          callee.name.text === "primaryKey");
      if (isPk) {
        const arg = node.arguments[0];
        if (arg && ts.isObjectLiteralExpression(arg)) {
          for (const prop of arg.properties) {
            if (
              ts.isPropertyAssignment(prop) &&
              ts.isIdentifier(prop.name) &&
              prop.name.text === "columns" &&
              ts.isArrayLiteralExpression(prop.initializer)
            ) {
              for (const element of prop.initializer.elements) {
                if (ts.isPropertyAccessExpression(element)) {
                  columns.add(element.name.text);
                }
              }
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(extraConfigArg);
  return columns;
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
  const factories = new Set<string>();
  const namespaces = new Set<string>();

  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !SCHEMA_MODULES.has(statement.moduleSpecifier.text)
    )
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
    } else if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        const imported = (element.propertyName ?? element.name).text;
        if (TABLE_FACTORY_NAMES.has(imported)) {
          factories.add(element.name.text);
        }
      }
    }
  }

  const isTableCall = (expr: ts.Expression): expr is ts.CallExpression => {
    if (!ts.isCallExpression(expr)) return false;
    const callee = expr.expression;
    if (ts.isIdentifier(callee) && factories.has(callee.text)) return true;
    if (
      ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      namespaces.has(callee.expression.text) &&
      TABLE_FACTORY_NAMES.has(callee.name.text)
    )
      return true;
    if (
      ts.isElementAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      namespaces.has(callee.expression.text) &&
      ts.isStringLiteral(callee.argumentExpression) &&
      TABLE_FACTORY_NAMES.has(callee.argumentExpression.text)
    )
      return true;
    return false;
  };

  const discovered: DiscoveredTable[] = [];
  for (const statement of source.statements) {
    if (
      !ts.isVariableStatement(statement) ||
      !statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    )
      continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        !ts.isIdentifier(declaration.name) ||
        !declaration.initializer ||
        !isTableCall(declaration.initializer)
      )
        continue;
      const call = declaration.initializer;
      const nameArg = call.arguments[0];
      const columnsArg = call.arguments[1];
      if (!nameArg || !ts.isStringLiteral(nameArg)) continue;
      const compositePkCols = collectCompositePrimaryKeyColumns(
        call.arguments[2],
      );
      const parsedColumns: DiscoveredColumn[] = [];
      if (columnsArg && ts.isObjectLiteralExpression(columnsArg)) {
        for (const prop of columnsArg.properties) {
          if (!ts.isPropertyAssignment(prop)) continue;
          const colKey = ts.isIdentifier(prop.name)
            ? prop.name.text
            : ts.isStringLiteral(prop.name)
              ? prop.name.text
              : undefined;
          if (!colKey) continue;
          parsedColumns.push(
            analyzeColumnExpression(colKey, prop.initializer, compositePkCols),
          );
        }
      }
      discovered.push({
        owner,
        symbol: declaration.name.text,
        sqlName: nameArg.text,
        schemaFile,
        path,
        requiredColumns: inferRequiredColumns(parsedColumns),
      });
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

/**
 * Produce updated `src/testing.ts` source registering every missing table via
 * `makeTableFactory(table, { required: [...] })` inside `testFactories`.
 */
export function buildFactoryFileUpdate(
  existingContent: string | undefined,
  missingTables: readonly DiscoveredTable[],
): string {
  if (missingTables.length === 0) return existingContent ?? "";

  if (existingContent === undefined) {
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
    lines.push("");
    lines.push("export const testFactories = {");
    lines.push(...entries);
    lines.push("} as const;");
    lines.push("");
    return lines.join("\n");
  }

  let updated = ensureNamedImports(existingContent, "@tx-agent-kit/testing", [
    "makeTableFactory",
  ]);
  const publicSymbols = missingTables
    .filter((t) => t.schemaFile === "schema")
    .map((t) => t.symbol);
  const internalSymbols = missingTables
    .filter((t) => t.schemaFile === "schema.internal")
    .map((t) => t.symbol);
  updated = ensureNamedImports(updated, "./schema", publicSymbols);
  updated = ensureNamedImports(updated, "./schema.internal", internalSymbols);

  const source = ts.createSourceFile(
    "testing.ts",
    updated,
    ts.ScriptTarget.Latest,
    true,
  );
  const existingDecls = collectDeclaredNames(source);
  const additions: {
    readonly table: DiscoveredTable;
    readonly factoryName: string;
    readonly declaration: string;
  }[] = [];

  for (const table of missingTables) {
    let factoryName = `create${toPascalCase(table.symbol)}Factory`;
    if (existingDecls.has(factoryName)) {
      factoryName = `create${toPascalCase(table.sqlName)}Factory`;
    }
    existingDecls.add(factoryName);
    additions.push({
      table,
      factoryName,
      declaration: formatFactoryDeclaration(table, factoryName),
    });
  }

  const obj = findTestFactoriesObjectLiteral(source);
  if (!obj) {
    const declarationsBlock = additions.map((a) => a.declaration).join("\n");
    const entriesBlock = additions
      .map((a) => `  ${JSON.stringify(a.table.sqlName)}: ${a.factoryName},`)
      .join("\n");
    const trailing = updated.endsWith("\n") ? "" : "\n";
    return `${updated}${trailing}${declarationsBlock}\nexport const testFactories = {\n${entriesBlock}\n} as const;\n`;
  }

  // Insert entries into the existing `testFactories` object literal first
  // (higher offset in file), then insert factory declarations before the
  // enclosing statement (lower offset in file).
  const closeBrace = obj.end - 1;
  const beforeClose = updated.slice(obj.getStart(source), closeBrace);
  const hasExistingProps = obj.properties.length > 0;
  const isMultiline = beforeClose.includes("\n");
  const trimmedBeforeClose = beforeClose.trimEnd();
  const needsComma =
    hasExistingProps && !trimmedBeforeClose.endsWith(",");

  const entryText = additions
    .map((a) => `${JSON.stringify(a.table.sqlName)}: ${a.factoryName}`)
    .join(isMultiline ? ",\n  " : ", ");

  const insertion = isMultiline
    ? `${needsComma ? "," : ""}\n  ${entryText},\n`
    : `${needsComma ? ", " : ""}${entryText}`;

  const insertPos = isMultiline
    ? obj.getStart(source) + trimmedBeforeClose.length
    : closeBrace;

  updated =
    updated.slice(0, insertPos) + insertion + updated.slice(closeBrace);

  // Re-parse to locate the top-level statement owning `testFactories`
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
    updated =
      updated.slice(0, stmtStart) + declBlock + updated.slice(stmtStart);
  } else {
    const trailing = updated.endsWith("\n") ? "" : "\n";
    updated = `${updated}${trailing}${declBlock}`;
  }
  return updated;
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
    const tables: DiscoveredTable[] = [];
    for (const file of ["schema.ts", "schema.internal.ts"] as const) {
      const relPath = `packages/domains/${owner}/src/${file}`;
      const absPath = join(root, relPath);
      if (!existsSync(absPath)) continue;
      const content = await readFile(absPath, "utf8");
      tables.push(...parseSchemaTableSpecs(relPath, content));
    }
    if (tables.length === 0) continue;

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
    if (domainMissing.length === 0) continue;
    missing.push(...domainMissing);

    if (options?.fix) {
      const nextContent = buildFactoryFileUpdate(existingContent, domainMissing);
      await writeFile(testingAbs, nextContent, "utf8");
      updatedFiles.push(testingRel);
    }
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
