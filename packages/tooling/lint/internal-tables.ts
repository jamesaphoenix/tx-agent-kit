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

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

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
    const isExported =
      ts.canHaveModifiers(statement) &&
      ts
        .getModifiers(statement)
        ?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (isExported) {
      if (ts.isVariableStatement(statement)) {
        for (const decl of statement.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) symbols.add(decl.name.text);
        }
      } else if (
        (ts.isFunctionDeclaration(statement) ||
          ts.isClassDeclaration(statement) ||
          ts.isInterfaceDeclaration(statement) ||
          ts.isTypeAliasDeclaration(statement)) &&
        statement.name
      ) {
        symbols.add(statement.name.text);
      }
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

export function collectModuleReferences(path: string, content: string): ModuleRef[] {
  const source = ts.createSourceFile(
    path,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const refs: ModuleRef[] = [];

  const visit = (node: ts.Node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const names: string[] = [];
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          names.push((el.propertyName ?? el.name).text);
        }
      }
      refs.push({ specifier: node.moduleSpecifier.text, importedNames: names });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const names: string[] = [];
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) {
          names.push((el.propertyName ?? el.name).text);
        }
      }
      refs.push({ specifier: node.moduleSpecifier.text, importedNames: names });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      refs.push({ specifier: node.arguments[0].text, importedNames: [] });
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      refs.push({
        specifier: node.argument.literal.text,
        importedNames: [],
      });
    }
    ts.forEachChild(node, visit);
  };

  visit(source);
  return refs;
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
    const refs = collectModuleReferences(file.path, file.content);

    for (const ref of refs) {
      const { specifier, importedNames } = ref;

      // 1. Direct reference to schema.internal (relative or package subpath)
      if (
        /(?:^|\/)schema\.internal(?:\.[cm]?ts)?$/.test(specifier) ||
        specifier.endsWith("/schema/internal")
      ) {
        failures.push(
          `${file.path}: internal table module "${specifier}" cannot be imported by browser/API surfaces`,
        );
        continue;
      }

      // 2. Relative resolution pointing directly to any domain's schema.internal.ts
      if (specifier.startsWith(".")) {
        const normalized = relative(
          "/",
          resolve("/", file.path, "..", specifier),
        )
          .split(sep)
          .join("/");
        if (
          /^packages\/domains\/[^/]+\/src\/schema\.internal(?:\.ts)?$/.test(
            normalized,
          )
        ) {
          failures.push(
            `${file.path}: internal table module "${specifier}" cannot be imported by browser/API surfaces`,
          );
          continue;
        }
        // Check if `./schema` leaks an internal symbol owned by the same domain
        if (
          fileOwner &&
          /^packages\/domains\/[^/]+\/src\/schema(?:\.ts)?$/.test(normalized)
        ) {
          const internalSymbols = byOwner.get(fileOwner);
          if (internalSymbols) {
            for (const name of importedNames) {
              if (internalSymbols.has(name)) {
                failures.push(
                  `${file.path}: internal table export "${name}" from "${fileOwner}/src/schema.internal.ts" cannot be imported by browser/API surfaces`,
                );
              }
            }
          }
        }
      }

      // 3. Package-specifier import leaking an internal symbol from `@domains/<owner>`
      const pkgMatch = /^@(?:tx-agent-kit|domains)\/([^/]+)(?:\/(.*))?$/.exec(specifier);
      if (pkgMatch) {
        const targetOwner = pkgMatch[1];
        const internalSymbols = targetOwner ? byOwner.get(targetOwner) : undefined;
        if (internalSymbols) {
          for (const name of importedNames) {
            if (internalSymbols.has(name)) {
              failures.push(
                `${file.path}: internal table export "${name}" from "${targetOwner}/src/schema.internal.ts" cannot be imported by browser/API surfaces`,
              );
            }
          }
        }
      }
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
