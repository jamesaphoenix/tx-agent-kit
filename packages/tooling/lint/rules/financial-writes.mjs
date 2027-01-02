// @ts-check
import { fileContext, memberName, sqlText, staticString } from "../context.mjs";

const APPEND_ONLY_SYMBOLS = new Map([
  ["creditLedger", "credit_ledger"],
  ["usageRecords", "usage_records"],
  ["creditReversals", "credit_reversals"],
  ["budgetFundings", "budget_fundings"],
]);

const RETAINED_STATE_SYMBOLS = new Map([
  ["creditAccounts", "credit_accounts"],
  ["creditReservations", "credit_reservations"],
  ["meteredActions", "metered_actions"],
  ["budgetRequests", "budget_requests"],
  ["jobBudgets", "job_budgets"],
]);

const ALL_SYMBOLS = new Map([
  ...APPEND_ONLY_SYMBOLS,
  ...RETAINED_STATE_SYMBOLS,
]);

const APPEND_ONLY_SQL = [
  "credit_ledger",
  "usage_records",
  "credit_reversals",
  "budget_fundings",
];

const RETAINED_STATE_SQL = [
  "credit_accounts",
  "credit_reservations",
  "metered_actions",
  "budget_requests",
  "job_budgets",
];

const ALL_SQL = [...APPEND_ONLY_SQL, ...RETAINED_STATE_SQL];

const QUALIFIER = `(?:["'\`]?[a-zA-Z_][a-zA-Z0-9_]*["'\`]?\\.)?["'\`]?`;

const RETENTION_SQL_PATTERNS = [
  new RegExp(
    `\\bDELETE\\s+FROM\\s+(?:ONLY\\s+)?${QUALIFIER}(?:${ALL_SQL.join("|")})\\b`,
    "i",
  ),
  new RegExp(
    `\\bTRUNCATE\\s+(?:TABLE\\s+)?(?:ONLY\\s+)?${QUALIFIER}(?:${ALL_SQL.join("|")})\\b`,
    "i",
  ),
  new RegExp(
    `\\bUPDATE\\s+(?:ONLY\\s+)?${QUALIFIER}(?:${APPEND_ONLY_SQL.join("|")})\\b`,
    "i",
  ),
  new RegExp(
    `\\b(?:INSERT\\s+OR\\s+)?REPLACE\\s+INTO\\s+${QUALIFIER}(?:${APPEND_ONLY_SQL.join("|")})\\b`,
    "i",
  ),
  new RegExp(
    `\\bMERGE\\s+INTO\\s+(?:ONLY\\s+)?${QUALIFIER}(?:${APPEND_ONLY_SQL.join("|")})\\b`,
    "i",
  ),
];

const WRITER_SQL_PATTERNS = [
  new RegExp(
    `\\bUPDATE\\s+(?:ONLY\\s+)?${QUALIFIER}(?:${RETAINED_STATE_SQL.join("|")})\\b`,
    "i",
  ),
  new RegExp(
    `\\b(?:INSERT\\s+(?:OR\\s+(?:ABORT|FAIL|IGNORE|REPLACE|ROLLBACK)\\s+)?INTO|REPLACE\\s+INTO|MERGE\\s+INTO(?:\\s+ONLY)?)\\s+${QUALIFIER}(?:${ALL_SQL.join("|")})\\b`,
    "i",
  ),
];

const CREDIT_IMPORT_SOURCES = new Set([
  "@domains/credits",
  "@domains/credits/schema",
  "@domains/credits/schema.internal",
  "@domains/credits/schema/internal",
  "./schema",
  "./schema.ts",
  "./schema.internal",
  "./schema.internal.ts",
]);

/**
 * @param {import("../types.ts").AstNode} specifier
 * @param {{ importedSymbols: Map<string, string>; namespaces: Set<string> }} imports
 */
function recordCreditSpecifier(specifier, imports) {
  if (specifier.type === "ImportNamespaceSpecifier") {
    imports.namespaces.add(specifier.local.name);
    return;
  }
  if (specifier.type !== "ImportSpecifier") return;
  const imported =
    specifier.imported.type === "Identifier"
      ? specifier.imported.name
      : specifier.imported.value;
  if (ALL_SYMBOLS.has(imported)) {
    imports.importedSymbols.set(specifier.local.name, imported);
  }
}

/**
 * @param {readonly import("../types.ts").AstNode[]} body
 * @param {boolean} localInCredits
 */
function collectCreditImports(body, localInCredits) {
  const imports = {
    importedSymbols: /** @type {Map<string, string>} */ (new Map()),
    namespaces: /** @type {Set<string>} */ (new Set()),
  };
  for (const node of body) {
    if (node.type !== "ImportDeclaration") continue;
    const source = staticString(node.source);
    if (!source || !CREDIT_IMPORT_SOURCES.has(source)) continue;
    if (source.startsWith("./") && !localInCredits) continue;
    for (const specifier of node.specifiers) {
      recordCreditSpecifier(specifier, imports);
    }
  }
  return imports;
}

/**
 * Resolve an AST expression to its canonical Drizzle symbol name if it
 * refers to one of the 9 financial/audit tables.
 * @param {import("../types.ts").AstNode | null | undefined} expr
 * @param {{ importedSymbols: Map<string, string>; namespaces: Set<string> }} imports
 */
function resolveCanonicalSymbol(expr, imports) {
  if (!expr) return undefined;
  if (expr.type === "Identifier") {
    return (
      imports.importedSymbols.get(expr.name) ??
      (ALL_SYMBOLS.has(expr.name) ? expr.name : undefined)
    );
  }
  if (expr.type === "MemberExpression") {
    const prop = memberName(expr);
    if (!prop || !ALL_SYMBOLS.has(prop)) return undefined;
    if (
      expr.object.type === "Identifier" &&
      (imports.namespaces.has(expr.object.name) || ALL_SYMBOLS.has(prop))
    ) {
      return prop;
    }
  }
  return undefined;
}

/**
 * @param {string} value
 * @param {boolean} owned
 * @returns {"retention" | "writer" | undefined}
 */
function classifySqlViolation(value, owned) {
  if (RETENTION_SQL_PATTERNS.some((pattern) => pattern.test(value))) {
    return "retention";
  }
  if (!owned && WRITER_SQL_PATTERNS.some((pattern) => pattern.test(value))) {
    return "writer";
  }
  return undefined;
}

/**
 * @param {string} method
 * @param {string} canonical
 * @param {boolean} owned
 * @returns {"retention" | "writer" | undefined}
 */
function classifyMutationViolation(method, canonical, owned) {
  if (method === "delete") return "retention";
  if (method === "update" && APPEND_ONLY_SYMBOLS.has(canonical)) {
    return "retention";
  }
  return owned ? undefined : "writer";
}

/** @type {import('../types.ts').Rule} */
export default {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Enforce credits domain write ownership and immutability on financial ledger, balance, reservation, and metering audit tables.",
    },
    messages: {
      writer:
        "Financial ledger, account, reservation, usage and metering writes belong to the credits domain service. Audit rows are immutable.",
      retention:
        "Never update append-only financial ledger rows or delete/truncate immutable financial audit rows.",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    if (/\.test\.[cm]?tsx?$/.test(path)) return {};
    const owned = /^packages\/domains\/credits\/src\/(service|metering)\.ts$/.test(
      path,
    );
    const localInCredits = path.startsWith("packages/domains/credits/src/");
    const imports = collectCreditImports(
      context.sourceCode.ast.body,
      localInCredits,
    );

    /** @param {import("../types.ts").AstNode} node */
    const checkSql = (node) => {
      const value = sqlText(node, (expr) => {
        const canonical = resolveCanonicalSymbol(expr, imports);
        return canonical ? ALL_SYMBOLS.get(canonical) : undefined;
      });
      if (!value) return;
      const messageId = classifySqlViolation(value, owned);
      if (messageId) context.report({ node, messageId });
    };

    return {
      TemplateLiteral: checkSql,
      Literal: checkSql,
      CallExpression(node) {
        const method = memberName(node.callee);
        if (method !== "insert" && method !== "update" && method !== "delete")
          return;
        const canonical = resolveCanonicalSymbol(node.arguments[0], imports);
        if (!canonical) return;
        const messageId = classifyMutationViolation(method, canonical, owned);
        if (messageId) context.report({ node, messageId });
      },
    };
  },
};
