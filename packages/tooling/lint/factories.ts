import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";

export type ModuleResolver = (specifier: string) => string | undefined;

const FACTORY_WRAPPER_CALLS = new Set([
  "freeze",
  "defineTestFactories",
  "makeTestFactories",
  "makeFactories",
  "createTestFactories",
]);

/** Unwrap TS type wrappers (`as const`, `satisfies`, parens, `<const>`, `!`). */
export function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (true) {
    if (
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isParenthesizedExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isNonNullExpression(current)
    ) {
      current = current.expression;
      continue;
    }
    return current;
  }
}

function collectLocalBindings(source: ts.SourceFile): Map<string, ts.Expression> {
  const locals = new Map<string, ts.Expression>();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) {
        locals.set(declaration.name.text, declaration.initializer);
      }
    }
  }
  return locals;
}

function isFactoryWrapperCallee(expr: ts.Expression): boolean {
  if (ts.isIdentifier(expr)) return FACTORY_WRAPPER_CALLS.has(expr.text);
  if (ts.isPropertyAccessExpression(expr)) {
    return (
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === "Object" &&
      expr.name.text === "freeze"
    );
  }
  return false;
}

function resolveObjectLiteral(
  expr: ts.Expression,
  locals: ReadonlyMap<string, ts.Expression>,
  seen: Set<string>,
): ts.ObjectLiteralExpression | undefined {
  const inner = unwrapExpression(expr);
  if (ts.isObjectLiteralExpression(inner)) return inner;
  if (ts.isIdentifier(inner)) {
    if (seen.has(inner.text)) return undefined;
    const bound = locals.get(inner.text);
    if (!bound) return undefined;
    seen.add(inner.text);
    return resolveObjectLiteral(bound, locals, seen);
  }
  if (
    ts.isCallExpression(inner) &&
    inner.arguments.length >= 1 &&
    isFactoryWrapperCallee(inner.expression)
  ) {
    const firstArg = inner.arguments[0];
    if (firstArg) return resolveObjectLiteral(firstArg, locals, seen);
  }
  return undefined;
}

function propertyKeyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name))
    return name.text;
  if (ts.isComputedPropertyName(name)) {
    const inner = unwrapExpression(name.expression);
    if (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner))
      return inner.text;
  }
  return undefined;
}

function extractNamesFromObjectLiteral(
  obj: ts.ObjectLiteralExpression,
  locals: ReadonlyMap<string, ts.Expression>,
  seen: Set<string>,
): string[] {
  const names: string[] = [];
  for (const property of obj.properties) {
    if (ts.isPropertyAssignment(property) || ts.isMethodDeclaration(property)) {
      const key = propertyKeyName(property.name);
      if (key !== undefined) names.push(key);
    } else if (ts.isShorthandPropertyAssignment(property)) {
      names.push(property.name.text);
    } else if (ts.isSpreadAssignment(property)) {
      const spreadObj = resolveObjectLiteral(
        property.expression,
        locals,
        new Set(seen),
      );
      if (spreadObj) {
        names.push(...extractNamesFromObjectLiteral(spreadObj, locals, seen));
      }
    }
  }
  return names;
}

function findVariableExportTestFactories(
  statement: ts.VariableStatement,
  locals: ReadonlyMap<string, ts.Expression>,
): ts.ObjectLiteralExpression | undefined {
  const isExported = statement.modifiers?.some(
    (m) => m.kind === ts.SyntaxKind.ExportKeyword,
  );
  if (!isExported) return undefined;
  for (const declaration of statement.declarationList.declarations) {
    if (
      ts.isIdentifier(declaration.name) &&
      declaration.name.text === "testFactories" &&
      declaration.initializer
    ) {
      return resolveObjectLiteral(
        declaration.initializer,
        locals,
        new Set(["testFactories"]),
      );
    }
  }
  return undefined;
}

function findLocalReexportTestFactories(
  statement: ts.ExportDeclaration,
  locals: ReadonlyMap<string, ts.Expression>,
): ts.ObjectLiteralExpression | undefined {
  if (
    statement.moduleSpecifier ||
    !statement.exportClause ||
    !ts.isNamedExports(statement.exportClause)
  ) {
    return undefined;
  }
  const element = statement.exportClause.elements.find(
    (el) => el.name.text === "testFactories",
  );
  if (!element) return undefined;
  const localName = (element.propertyName ?? element.name).text;
  const initializer = locals.get(localName);
  if (!initializer) return undefined;
  return resolveObjectLiteral(initializer, locals, new Set([localName]));
}

/** Locate the exported `testFactories` object literal inside a single SourceFile. */
export function findTestFactoriesObjectLiteral(
  source: ts.SourceFile,
): ts.ObjectLiteralExpression | undefined {
  const locals = collectLocalBindings(source);
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) {
      const found = findVariableExportTestFactories(statement, locals);
      if (found) return found;
    } else if (ts.isExportDeclaration(statement)) {
      const found = findLocalReexportTestFactories(statement, locals);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * Create a filesystem module resolver for following relative re-exports
 * (e.g. `export { testFactories } from "./test-factories"`) inside a domain.
 */
export function createFsModuleResolver(filePath: string): ModuleResolver {
  const baseDir = dirname(resolve(filePath));
  return (specifier) => {
    if (!specifier.startsWith(".")) return undefined;
    const candidates = [
      resolve(baseDir, specifier),
      resolve(baseDir, `${specifier}.ts`),
      resolve(baseDir, `${specifier}.mts`),
      resolve(baseDir, specifier, "index.ts"),
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return readFileSync(candidate, "utf8");
      }
    }
    return undefined;
  };
}

function extractAliasedFactoryNames(
  specifier: string,
  targetContent: string,
  aliasName: string,
): string[] | undefined {
  const targetSource = ts.createSourceFile(
    `${specifier}.ts`,
    targetContent,
    ts.ScriptTarget.Latest,
    true,
  );
  const targetLocals = collectLocalBindings(targetSource);
  const targetExpr = targetLocals.get(aliasName);
  if (!targetExpr) return undefined;
  const obj = resolveObjectLiteral(
    targetExpr,
    targetLocals,
    new Set([aliasName]),
  );
  return obj
    ? extractNamesFromObjectLiteral(obj, targetLocals, new Set([aliasName]))
    : undefined;
}

function resolveReexportFactories(
  statement: ts.ExportDeclaration,
  resolveModule: ModuleResolver,
  visited: ReadonlySet<string>,
): string[] | undefined {
  if (
    !statement.moduleSpecifier ||
    !ts.isStringLiteral(statement.moduleSpecifier)
  ) {
    return undefined;
  }
  const specifier = statement.moduleSpecifier.text;
  if (visited.has(specifier)) return undefined;

  const namedElement =
    statement.exportClause && ts.isNamedExports(statement.exportClause)
      ? statement.exportClause.elements.find(
          (element) => element.name.text === "testFactories",
        )
      : undefined;
  if (statement.exportClause && !namedElement) return undefined;

  const targetContent = resolveModule(specifier);
  if (targetContent === undefined) return undefined;

  const reexportedTargetName = namedElement?.propertyName?.text;
  if (reexportedTargetName && reexportedTargetName !== "testFactories") {
    const aliased = extractAliasedFactoryNames(
      specifier,
      targetContent,
      reexportedTargetName,
    );
    if (aliased) return aliased;
  }

  const nextVisited = new Set(visited);
  nextVisited.add(specifier);
  const found = factoryNames(targetContent, resolveModule, nextVisited);
  return found.length > 0 ? found : undefined;
}

export function factoryNames(
  content: string,
  resolveModule?: ModuleResolver,
  visited = new Set<string>(),
): string[] {
  const source = ts.createSourceFile(
    "testing.ts",
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const locals = collectLocalBindings(source);
  const direct = findTestFactoriesObjectLiteral(source);
  if (direct) {
    return extractNamesFromObjectLiteral(
      direct,
      locals,
      new Set(["testFactories"]),
    );
  }
  if (!resolveModule) return [];
  for (const statement of source.statements) {
    if (!ts.isExportDeclaration(statement)) continue;
    const found = resolveReexportFactories(statement, resolveModule, visited);
    if (found) return found;
  }
  return [];
}

export function checkFactoryCoverage(
  tables: readonly { name: string; owner: string }[],
  registries: readonly { owner: string; names: readonly string[] }[],
) {
  const expected = new Set(tables.map((t) => `${t.owner}.${t.name}`));
  const actual = new Set<string>();
  const failures: string[] = [];
  for (const registry of registries)
    for (const name of registry.names) {
      const key = `${registry.owner}.${name}`;
      if (actual.has(key)) failures.push(`Duplicate test factory: ${key}`);
      if (!expected.has(key)) failures.push(`Orphan test factory: ${key}`);
      actual.add(key);
    }
  for (const key of expected)
    if (!actual.has(key)) failures.push(`Missing test factory: ${key}`);
  return failures;
}
