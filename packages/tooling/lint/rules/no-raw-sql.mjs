// @ts-check
import { fileContext, staticString } from "../context.mjs";

const SQLITE_DRIVERS = new Set(["node:sqlite", "better-sqlite3", "bun:sqlite"]);

/** An SQL statement, written the way this codebase writes them (upper-case keywords). */
export const SQL_STATEMENT =
  /^\s*(?:SELECT\b[\s\S]*\bFROM\b|INSERT\s+(?:OR\s+\w+\s+)?INTO\b|REPLACE\s+INTO\b|UPDATE\s+\w+\s+SET\b|DELETE\s+FROM\b|WITH\s+(?:RECURSIVE\s+)?\w+\s+AS\s*\(|CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|TRIGGER|VIEW)\b|ALTER\s+TABLE\b|DROP\s+(?:TABLE|INDEX|TRIGGER|VIEW)\b|PRAGMA\s|BEGIN(?:\s+IMMEDIATE)?\s*;?\s*$|COMMIT\s*;?\s*$|ROLLBACK\s*;?\s*$|VACUUM\b)/;

/**
 * Database access goes through Drizzle tables and services owned by a domain. Outside
 * packages/domains/<owner>/src there is no SQLite driver and no hand-written SQL, so there are no
 * hand-decoded rows either. The database drivers (packages/runtime/src/providers) and migration
 * tooling (scripts) are infrastructure and exempt. Modules still on hand-written SQL are listed in
 * the rule's `legacy` option until they move to Drizzle; legacy-lists.test.ts keeps that list
 * shrinking.
 * @type {import('../types.ts').Rule}
 */
const rule = {
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: { legacy: { type: "array", items: { type: "string" } } },
        additionalProperties: false,
      },
    ],
    docs: {
      description: "Ban SQLite drivers and hand-written SQL outside domain packages; use the owning domain's Drizzle service.",
    },
    messages: {
      driver: "Do not open SQLite with '{{specifier}}' here. Use the owning domain's Drizzle tables and service.",
      sql: "Do not write SQL here. Query through the owning domain's Drizzle tables and service in packages/domains.",
    },
  },
  create(context) {
    const { path, owner } = fileContext(context);
    const option = context.options[0];
    const listed = typeof option === "object" && option !== null && !Array.isArray(option) ? option.legacy : undefined;
    const legacy = new Set(Array.isArray(listed) ? listed.filter((entry) => typeof entry === "string") : []);
    if (
      owner !== undefined ||
      legacy.has(path) ||
      /\.test\.[cm]?tsx?$/.test(path) ||
      path.endsWith("/testing.ts") ||
      path.startsWith("packages/tooling/") ||
      // Database infrastructure, not application code: the drivers and the migration tooling.
      path.startsWith("packages/runtime/src/providers/") ||
      path.startsWith("scripts/")
    )
      return {};

    /** @param {import('../types.ts').AstNode | null | undefined} node */
    const checkDriver = (node) => {
      const specifier = staticString(node);
      if (specifier !== undefined && node != null && SQLITE_DRIVERS.has(specifier))
        context.report({ node, messageId: "driver", data: { specifier } });
    };
    /** @param {import('../types.ts').AstNode} node @param {string} text */
    const checkText = (node, text) => {
      if (SQL_STATEMENT.test(text)) context.report({ node, messageId: "sql" });
    };

    return {
      ImportDeclaration: (node) => checkDriver(node.source),
      ImportExpression: (node) => checkDriver(node.source),
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require") checkDriver(node.arguments[0]);
      },
      Literal(node) {
        if (typeof node.value === "string") checkText(node, node.value);
      },
      TemplateLiteral(node) {
        checkText(node, node.quasis.map((q) => q.value.cooked ?? q.value.raw).join("?"));
      },
    };
  },
};

export default rule;
