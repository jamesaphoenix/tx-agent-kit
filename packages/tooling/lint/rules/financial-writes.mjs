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

const DELETE_ANY_RE = new RegExp(
  `\\bDELETE\\s+FROM\\s+(?:ONLY\\s+)?${QUALIFIER}(?:${ALL_SQL.join("|")})\\b`,
  "i",
);

const TRUNCATE_ANY_RE = new RegExp(
  `\\bTRUNCATE\\s+(?:TABLE\\s+)?(?:ONLY\\s+)?${QUALIFIER}(?:${ALL_SQL.join("|")})\\b`,
  "i",
);

const UPDATE_APPEND_ONLY_RE = new RegExp(
  `\\bUPDATE\\s+(?:ONLY\\s+)?${QUALIFIER}(?:${APPEND_ONLY_SQL.join("|")})\\b`,
  "i",
);

const REPLACE_APPEND_ONLY_RE = new RegExp(
  `\\b(?:INSERT\\s+OR\\s+)?REPLACE\\s+INTO\\s+${QUALIFIER}(?:${APPEND_ONLY_SQL.join("|")})\\b`,
  "i",
);

const MERGE_APPEND_ONLY_RE = new RegExp(
  `\\bMERGE\\s+INTO\\s+(?:ONLY\\s+)?${QUALIFIER}(?:${APPEND_ONLY_SQL.join("|")})\\b`,
  "i",
);

const UPDATE_STATE_RE = new RegExp(
  `\\bUPDATE\\s+(?:ONLY\\s+)?${QUALIFIER}(?:${RETAINED_STATE_SQL.join("|")})\\b`,
  "i",
);

const WRITE_ANY_RE = new RegExp(
  `\\b(?:INSERT\\s+(?:OR\\s+(?:ABORT|FAIL|IGNORE|REPLACE|ROLLBACK)\\s+)?INTO|REPLACE\\s+INTO|MERGE\\s+INTO(?:\\s+ONLY)?)\\s+${QUALIFIER}(?:${ALL_SQL.join("|")})\\b`,
  "i",
);

const CREDIT_IMPORT_SOURCES = new Set([
  "@tx-agent-kit/credits",
  "@tx-agent-kit/credits/schema",
  "@tx-agent-kit/credits/schema.internal",
  "@tx-agent-kit/credits/schema/internal",
  "./schema",
  "./schema.ts",
  "./schema.internal",
  "./schema.internal.ts",
]);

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

    /** @type {Map<string, string>} localName -> canonical Drizzle symbol */
    const importedSymbols = new Map();
    /** @type {Set<string>} */
    const namespaces = new Set();

    for (const node of context.sourceCode.ast.body) {
      if (node.type !== "ImportDeclaration") continue;
      const source = staticString(node.source);
      if (!source) continue;
      const isCreditSource =
        CREDIT_IMPORT_SOURCES.has(source) &&
        (!source.startsWith("./") || localInCredits);
      if (!isCreditSource) continue;
      for (const specifier of node.specifiers) {
        if (specifier.type === "ImportNamespaceSpecifier") {
          namespaces.add(specifier.local.name);
        } else if (specifier.type === "ImportSpecifier") {
          const imported =
            specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : specifier.imported.value;
          if (ALL_SYMBOLS.has(imported)) {
            importedSymbols.set(specifier.local.name, imported);
          }
        }
      }
    }

    /**
     * Resolve an AST expression to its canonical Drizzle symbol name if it
     * refers to one of the 9 financial/audit tables.
     * @param {import("../types.ts").AstNode | null | undefined} expr
     */
    const resolveCanonicalSymbol = (expr) => {
      if (!expr) return undefined;
      if (expr.type === "Identifier") {
        const mapped = importedSymbols.get(expr.name);
        if (mapped) return mapped;
        if (ALL_SYMBOLS.has(expr.name)) return expr.name;
        return undefined;
      }
      if (expr.type === "MemberExpression") {
        const prop = memberName(expr);
        if (!prop || !ALL_SYMBOLS.has(prop)) return undefined;
        if (
          expr.object.type === "Identifier" &&
          (namespaces.has(expr.object.name) || ALL_SYMBOLS.has(prop))
        ) {
          return prop;
        }
      }
      return undefined;
    };

    /** @param {import("../types.ts").AstNode} node */
    const checkSql = (node) => {
      const value = sqlText(node, (expr) => {
        const canonical = resolveCanonicalSymbol(expr);
        return canonical ? ALL_SYMBOLS.get(canonical) : undefined;
      });
      if (!value) return;
      if (
        DELETE_ANY_RE.test(value) ||
        TRUNCATE_ANY_RE.test(value) ||
        UPDATE_APPEND_ONLY_RE.test(value) ||
        REPLACE_APPEND_ONLY_RE.test(value) ||
        MERGE_APPEND_ONLY_RE.test(value)
      ) {
        context.report({ node, messageId: "retention" });
      } else if (!owned && (WRITE_ANY_RE.test(value) || UPDATE_STATE_RE.test(value))) {
        context.report({ node, messageId: "writer" });
      }
    };

    return {
      TemplateLiteral: checkSql,
      Literal: checkSql,
      CallExpression(node) {
        const method = memberName(node.callee);
        if (method !== "insert" && method !== "update" && method !== "delete")
          return;
        const canonical = resolveCanonicalSymbol(node.arguments[0]);
        if (!canonical) return;
        if (method === "delete") {
          context.report({ node, messageId: "retention" });
        } else if (method === "update") {
          if (APPEND_ONLY_SYMBOLS.has(canonical)) {
            context.report({ node, messageId: "retention" });
          } else if (!owned) {
            context.report({ node, messageId: "writer" });
          }
        } else if (!owned) {
          context.report({ node, messageId: "writer" });
        }
      },
    };
  },
};
