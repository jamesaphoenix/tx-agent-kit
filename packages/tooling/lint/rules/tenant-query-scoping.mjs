// @ts-check
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileContext, memberName, staticString } from "../context.mjs";
import { forEachAstChild, isGeneratedFile, isTestFile } from "./function-utils.mjs";

const QUERY_METHODS = new Set(["from", "update", "delete"]);
const TENANT_TABLE_EXPORT_PATTERN =
  /export\s+const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*tenantTable\s*\(/g;

/** @type {Map<string, ReadonlySet<string>>} */
const domainTenantTablesCache = new Map();

/**
 * Discover exported `tenantTable(...)` variable names for a domain (cached per root+owner).
 * @param {string} root
 * @param {string} owner
 */
function tenantTableExportsForDomain(root, owner) {
  const key = `${root}::${owner}`;
  const cached = domainTenantTablesCache.get(key);
  if (cached) return cached;

  /** @type {Set<string>} */
  const names = new Set();
  for (const file of ["schema.ts", "schema.internal.ts"]) {
    const abs = join(root, "packages/domains", owner, "src", file);
    if (!existsSync(abs)) continue;
    const content = readFileSync(abs, "utf8");
    for (const match of content.matchAll(TENANT_TABLE_EXPORT_PATTERN)) {
      if (match[1]) names.add(match[1]);
    }
  }
  domainTenantTablesCache.set(key, names);
  return names;
}

/**
 * Resolve which domain owns an imported schema specifier.
 * @param {string} source
 * @param {string} currentOwner
 */
function resolveSchemaOwner(source, currentOwner) {
  if (source === "./schema" || source === "./schema.internal") {
    return currentOwner;
  }
  return /^@domains\/([^/]+)(?:\/schema(?:\.internal)?)?$/.exec(source)?.[1];
}

/**
 * Extract local identifiers from an import declaration that bind exported tenant tables.
 * @param {readonly import('../types.ts').AstNode[]} specifiers
 * @param {ReadonlySet<string>} exported
 */
function matchingTenantLocals(specifiers, exported) {
  /** @type {string[]} */
  const locals = [];
  for (const spec of specifiers) {
    if (spec.type !== "ImportSpecifier") continue;
    const imported =
      spec.imported.type === "Identifier"
        ? spec.imported.name
        : String(spec.imported.value);
    if (exported.has(imported)) locals.push(spec.local.name);
  }
  return locals;
}

/**
 * Resolve imported local symbol names that refer to a `tenantTable(...)` export.
 * @param {string} root
 * @param {string} owner
 * @param {readonly import('../types.ts').AstNode[]} body
 */
function collectImportedTenantTables(root, owner, body) {
  /** @type {Set<string>} */
  const localTables = new Set();

  for (const stmt of body) {
    if (stmt.type !== "ImportDeclaration") continue;
    const source = staticString(stmt.source);
    const targetOwner = source ? resolveSchemaOwner(source, owner) : undefined;
    if (!targetOwner) continue;
    const exported = tenantTableExportsForDomain(root, targetOwner);
    for (const local of matchingTenantLocals(stmt.specifiers, exported)) {
      localTables.add(local);
    }
  }

  return localTables;
}

/**
 * True when an AST subtree references `tenantId` (as an identifier or member property).
 * @param {import('../types.ts').AstNode | null | undefined} rootNode
 */
function referencesTenantId(rootNode) {
  if (!rootNode) return false;
  let found = false;

  /** @param {import('../types.ts').AstNode} node */
  const walk = (node) => {
    if (found) return;
    if (node.type === "Identifier" && node.name === "tenantId") {
      found = true;
      return;
    }
    forEachAstChild(node, walk);
  };

  walk(rootNode);
  return found;
}

/**
 * Find the enclosing fluent Drizzle call chain and check whether any `.where(...)`
 * in that chain references `tenantId`.
 * @param {import('../types.ts').AstNode} callNode
 * @param {readonly import('../types.ts').AstNode[]} ancestors
 */
function chainHasTenantWhere(callNode, ancestors) {
  let cursor = callNode;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const parent = ancestors[i];
    if (!parent) break;
    if (parent.type === "MemberExpression" && parent.object === cursor) {
      cursor = parent;
      continue;
    }
    if (parent.type === "CallExpression" && parent.callee === cursor) {
      if (
        cursor.type === "MemberExpression" &&
        memberName(cursor) === "where" &&
        parent.arguments.some((arg) => referencesTenantId(arg))
      ) {
        return true;
      }
      cursor = parent;
      continue;
    }
    break;
  }
  return false;
}

/**
 * True when `callNode` sits inside `runListQueryFrom(..., { from: () => ... })`.
 * @param {readonly import('../types.ts').AstNode[]} ancestors
 */
function isInsideRunListQueryFrom(ancestors) {
  for (let i = ancestors.length - 1; i >= 2; i--) {
    const prop = ancestors[i];
    const obj = ancestors[i - 1];
    const call = ancestors[i - 2];
    if (
      prop?.type === "Property" &&
      prop.key.type === "Identifier" &&
      prop.key.name === "from" &&
      obj?.type === "ObjectExpression" &&
      call?.type === "CallExpression" &&
      call.callee.type === "Identifier" &&
      call.callee.name === "runListQueryFrom"
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Extract a named property value from an ObjectExpression.
 * @param {import('../types.ts').AstNode | null | undefined} obj
 * @param {string} propName
 */
function objectPropertyValue(obj, propName) {
  if (obj?.type !== "ObjectExpression") return undefined;
  for (const prop of obj.properties) {
    if (
      prop.type === "Property" &&
      prop.key.type === "Identifier" &&
      prop.key.name === propName
    ) {
      return prop.value;
    }
  }
  return undefined;
}

/**
 * Check whether the file yields `Database` (indicating a tenant-scoped domain service).
 * @param {string} sourceText
 */
function usesTenantDatabase(sourceText) {
  return /\byield\*\s+Database\b/.test(sourceText);
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Require explicit tenantId filtering in .where(...) and runListQuery() calls on tenantTable tables inside tenant-scoped domain services.",
    },
    messages: {
      missingTenantScope:
        "Query on tenant table '{{table}}' in a tenant-scoped domain service must filter by tenantId in .where(...) (defense-in-depth alongside Postgres RLS).",
    },
  },
  create(context) {
    const { root, path, owner } = fileContext(context);
    if (
      !owner ||
      isGeneratedFile(path) ||
      isTestFile(path) ||
      path.endsWith("/schema.ts") ||
      path.endsWith("/schema.internal.ts") ||
      path.endsWith("/testing.ts")
    ) {
      return {};
    }

    if (!usesTenantDatabase(context.sourceCode.getText())) return {};
    const tenantTables = collectImportedTenantTables(
      root,
      owner,
      context.sourceCode.ast.body,
    );
    if (tenantTables.size === 0) return {};

    /** @param {import('../types.ts').AstNode} node */
    const checkRunListQuery = (node) => {
      if (
        node.type !== "CallExpression" ||
        node.callee.type !== "Identifier" ||
        node.callee.name !== "runListQuery"
      ) {
        return;
      }
      const options = node.arguments[3];
      const tableExpr = objectPropertyValue(options, "table");
      if (tableExpr?.type !== "Identifier" || !tenantTables.has(tableExpr.name)) {
        return;
      }
      const whereExpr = objectPropertyValue(options, "where");
      if (!referencesTenantId(whereExpr)) {
        context.report({
          node,
          messageId: "missingTenantScope",
          data: { table: tableExpr.name },
        });
      }
    };

    return {
      CallExpression(node) {
        checkRunListQuery(node);
        if (node.callee.type !== "MemberExpression") return;
        const method = memberName(node.callee);
        if (!method || !QUERY_METHODS.has(method)) return;
        const target = node.arguments[0];
        if (target?.type !== "Identifier" || !tenantTables.has(target.name)) {
          return;
        }
        const ancestors = /** @type {import('../types.ts').AstNode[]} */ (
          context.sourceCode.getAncestors(node)
        );
        if (isInsideRunListQueryFrom(ancestors)) return;
        if (chainHasTenantWhere(node, ancestors)) return;

        context.report({
          node,
          messageId: "missingTenantScope",
          data: { table: target.name },
        });
      },
    };
  },
};

export default rule;
