import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";

export interface InternalTableRecord {
  readonly owner: string;
  readonly path: string;
  readonly exportedSymbols: readonly string[];
}

export interface BrowserSurfaceFile {
  readonly path: string;
  readonly content: string;
}

const SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);

function hasExportModifier(statement: ts.Statement): boolean {
  return Boolean(
    ts.canHaveModifiers(statement) &&
      ts
        .getModifiers(statement)
        ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword),
  );
}

function collectExportedDeclarationNames(
  statement: ts.Statement,
  symbols: Set<string>,
): void {
  if (ts.isVariableStatement(statement)) {
    for (const decl of statement.declarationList.declarations) {
      if (ts.isIdentifier(decl.name)) symbols.add(decl.name.text);
    }
    return;
  }
  const isNamedDecl =
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement);
  if (isNamedDecl && statement.name) {
    symbols.add(statement.name.text);
  }
}

/**
 * Extract every exported symbol name declared in a domain's `src/schema.internal.ts`.
 */
export function internalTableExports(
  path: string,
  content: string,
): InternalTableRecord | undefined {
  const owner = /^packages\/domains\/([^/]+)\/src\/schema\.internal\.ts$/.exec(
    path,
  )?.[1];
  if (!owner) return undefined;

  const source = ts.createSourceFile(
    path,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const symbols = new Set<string>();

  for (const statement of source.statements) {
    if (hasExportModifier(statement)) {
      collectExportedDeclarationNames(statement, symbols);
    }
    if (
      ts.isExportDeclaration(statement) &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const element of statement.exportClause.elements) {
        symbols.add(element.name.text);
      }
    }
  }

  return {
    owner,
    path,
    exportedSymbols: [...symbols].sort(),
  };
}

interface ModuleRef {
  readonly specifier: string;
  readonly importedNames: readonly string[];
}

function extractNamedSpecifiers(
  elements: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[],
): string[] {
  return elements.map((el) => (el.propertyName ?? el.name).text);
}

function staticModuleRef(node: ts.Node): ModuleRef | undefined {
  if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
    const bindings = node.importClause?.namedBindings;
    const importedNames =
      bindings && ts.isNamedImports(bindings)
        ? extractNamedSpecifiers(bindings.elements)
        : [];
    return { specifier: node.moduleSpecifier.text, importedNames };
  }
  if (
    ts.isExportDeclaration(node) &&
    node.moduleSpecifier &&
    ts.isStringLiteral(node.moduleSpecifier)
  ) {
    const importedNames =
      node.exportClause && ts.isNamedExports(node.exportClause)
        ? extractNamedSpecifiers(node.exportClause.elements)
        : [];
    return { specifier: node.moduleSpecifier.text, importedNames };
  }
  return undefined;
}

function dynamicModuleRef(node: ts.Node): ModuleRef | undefined {
  if (
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ImportKeyword &&
    node.arguments[0] &&
    ts.isStringLiteral(node.arguments[0])
  ) {
    return { specifier: node.arguments[0].text, importedNames: [] };
  }
  if (
    ts.isImportTypeNode(node) &&
    ts.isLiteralTypeNode(node.argument) &&
    ts.isStringLiteral(node.argument.literal)
  ) {
    return { specifier: node.argument.literal.text, importedNames: [] };
  }
  return undefined;
}

function moduleRefFromNode(node: ts.Node): ModuleRef | undefined {
  return staticModuleRef(node) ?? dynamicModuleRef(node);
}

export function collectModuleReferences(
  path: string,
  content: string,
): ModuleRef[] {
  const source = ts.createSourceFile(
    path,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const refs: ModuleRef[] = [];

  const visit = (node: ts.Node) => {
    const ref = moduleRefFromNode(node);
    if (ref) refs.push(ref);
    ts.forEachChild(node, visit);
  };

  visit(source);
  return refs;
}

function isDirectInternalSchemaRef(specifier: string): boolean {
  return (
    /(?:^|\/)schema\.internal(?:\.[cm]?ts)?$/.test(specifier) ||
    specifier.endsWith("/schema/internal")
  );
}

function findLeakedSymbolFailures(
  filePath: string,
  targetOwner: string,
  importedNames: readonly string[],
  byOwner: ReadonlyMap<string, ReadonlySet<string>>,
): string[] {
  const internalSymbols = byOwner.get(targetOwner);
  if (!internalSymbols) return [];
  return importedNames
    .filter((name) => internalSymbols.has(name))
    .map(
      (name) =>
        `${filePath}: internal table export "${name}" from "${targetOwner}/src/schema.internal.ts" cannot be imported by browser/API surfaces`,
    );
}

function checkModuleRefLeak(
  filePath: string,
  fileOwner: string | undefined,
  ref: ModuleRef,
  byOwner: ReadonlyMap<string, ReadonlySet<string>>,
): string[] {
  const { specifier, importedNames } = ref;

  if (isDirectInternalSchemaRef(specifier)) {
    return [
      `${filePath}: internal table module "${specifier}" cannot be imported by browser/API surfaces`,
    ];
  }

  if (specifier.startsWith(".")) {
    const normalized = relative("/", resolve("/", filePath, "..", specifier))
      .split(sep)
      .join("/");
    if (
      /^packages\/domains\/[^/]+\/src\/schema\.internal(?:\.ts)?$/.test(
        normalized,
      )
    ) {
      return [
        `${filePath}: internal table module "${specifier}" cannot be imported by browser/API surfaces`,
      ];
    }
    if (
      fileOwner &&
      /^packages\/domains\/[^/]+\/src\/schema(?:\.ts)?$/.test(normalized)
    ) {
      return findLeakedSymbolFailures(filePath, fileOwner, importedNames, byOwner);
    }
    return [];
  }

  const targetOwner = /^@(?:tx-agent-kit|domains)\/([^/]+)(?:\/(.*))?$/.exec(
    specifier,
  )?.[1];
  if (!targetOwner) return [];
  return findLeakedSymbolFailures(filePath, targetOwner, importedNames, byOwner);
}

/**
 * Statically verify that NO `schema.internal.ts` export is imported anywhere in
 * `packages/domains/<owner>/src/api.ts`, `packages/application/src/api.ts`,
 * `packages/application/src/{features/<name>,platform}/contract.ts`, or `apps/web/src/**`.
 */
export function checkInternalTableLeaks(
  internalRecords: readonly InternalTableRecord[],
  surfaceFiles: readonly BrowserSurfaceFile[],
): string[] {
  const byOwner = new Map<string, ReadonlySet<string>>();
  for (const record of internalRecords) {
    byOwner.set(record.owner, new Set(record.exportedSymbols));
  }

  const failures: string[] = [];
  for (const file of surfaceFiles) {
    const fileOwner = /^packages\/domains\/([^/]+)\/src\/api\.ts$/.exec(
      file.path,
    )?.[1];
    for (const ref of collectModuleReferences(file.path, file.content)) {
      failures.push(...checkModuleRefLeak(file.path, fileOwner, ref, byOwner));
    }
  }
  return failures;
}

async function collectWebFiles(
  root: string,
  dir: string,
  output: string[],
): Promise<void> {
  if (!existsSync(dir)) return;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectWebFiles(root, full, output);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!SOURCE_EXTENSIONS.has(extname(entry.name))) continue;
    const rel = relative(root, full).split(sep).join("/");
    if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(rel)) continue;
    output.push(rel);
  }
}

/**
 * Scan the repository for any `schema.internal.ts` export leaked into domain
 * `api.ts`, application `api.ts`, or `apps/web/src/**`.
 */
export async function scanInternalTableLeaks(root: string): Promise<string[]> {
  const domainsDir = join(root, "packages/domains");
  const domains = existsSync(domainsDir)
    ? (await readdir(domainsDir, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    : [];

  const internalRecords: InternalTableRecord[] = [];
  const surfacePaths: string[] = [];

  for (const owner of domains) {
    const internalRel = `packages/domains/${owner}/src/schema.internal.ts`;
    const internalAbs = join(root, internalRel);
    if (existsSync(internalAbs)) {
      const record = internalTableExports(
        internalRel,
        await readFile(internalAbs, "utf8"),
      );
      if (record) internalRecords.push(record);
    }

    const apiRel = `packages/domains/${owner}/src/api.ts`;
    if (existsSync(join(root, apiRel))) {
      surfacePaths.push(apiRel);
    }
  }

  const appApiRel = "packages/application/src/api.ts";
  if (existsSync(join(root, appApiRel))) {
    surfacePaths.push(appApiRel);
  }

  const featuresRel = "packages/application/src/features";
  const features = existsSync(join(root, featuresRel))
    ? await readdir(join(root, featuresRel))
    : [];
  for (const contractRel of [
    ...features.sort().map((name) => `${featuresRel}/${name}/contract.ts`),
    "packages/application/src/platform/contract.ts",
  ])
    if (existsSync(join(root, contractRel))) surfacePaths.push(contractRel);

  await collectWebFiles(root, join(root, "apps/web/src"), surfacePaths);

  const surfaceFiles: BrowserSurfaceFile[] = await Promise.all(
    surfacePaths.map(async (rel) => ({
      path: rel,
      content: await readFile(join(root, rel), "utf8"),
    })),
  );

  return checkInternalTableLeaks(internalRecords, surfaceFiles);
}
