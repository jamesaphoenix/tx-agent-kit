// @ts-check
import {
  TABLE_FACTORIES,
  fileContext,
  memberName,
  staticString,
} from "../context.mjs";

const ALLOWED_SCHEMA_PATH =
  /^packages\/domains\/[^/]+\/src\/schema(?:\.internal)?\.ts$/;
/** Makes the functions that declare tables, and no table itself. */
const TABLE_HELPERS =
  /^packages\/runtime\/src\/(?:providers\/[^/]+\/)?schema\.ts$/;
const SCHEMA_MODULES = new Set([
  "drizzle-orm/sqlite-core",
  "drizzle-orm/pg-core",
  "@tx-agent-kit/runtime/schema",
]);

/**
 * @param {import('../types.ts').AstNode} binding
 * @param {{ factories: Set<string>; namespaces: Set<string> }} bindings
 */
function recordTableFactoryBinding(binding, bindings) {
  if (binding.type === "ImportNamespaceSpecifier") {
    bindings.namespaces.add(binding.local.name);
    return;
  }
  if (binding.type !== "ImportSpecifier") return;
  const imported =
    binding.imported.type === "Identifier"
      ? binding.imported.name
      : binding.imported.value;
  if (TABLE_FACTORIES.includes(imported)) {
    bindings.factories.add(binding.local.name);
  }
}

/** @param {readonly import('../types.ts').AstNode[]} body */
function collectTableFactories(body) {
  const bindings = {
    factories: /** @type {Set<string>} */ (new Set()),
    namespaces: /** @type {Set<string>} */ (new Set()),
  };
  for (const node of body) {
    if (node.type !== "ImportDeclaration") continue;
    if (!SCHEMA_MODULES.has(staticString(node.source) ?? "")) continue;
    for (const binding of node.specifiers) {
      recordTableFactoryBinding(binding, bindings);
    }
  }
  return bindings;
}

/**
 * @param {import('../types.ts').AstNode} callee
 * @param {{ factories: Set<string>; namespaces: Set<string> }} bindings
 */
function isTableFactoryCall(callee, bindings) {
  if (callee.type === "Identifier") return bindings.factories.has(callee.name);
  return (
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    bindings.namespaces.has(callee.object.name) &&
    TABLE_FACTORIES.includes(memberName(callee) ?? "")
  );
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Declare named Drizzle tables only in their domain's schema.ts or schema.internal.ts.",
    },
    messages: {
      location:
        "Declare tables in packages/domains/<owner>/src/schema.ts or schema.internal.ts.",
      name: "Table names must be string literals for ownership verification.",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    if (/\.test\.[cm]?tsx?$/.test(path) || TABLE_HELPERS.test(path)) return {};
    const bindings = collectTableFactories(context.sourceCode.ast.body);
    return {
      CallExpression(node) {
        if (!isTableFactoryCall(node.callee, bindings)) return;
        if (!ALLOWED_SCHEMA_PATH.test(path)) {
          context.report({ node, messageId: "location" });
        }
        if (
          node.arguments[0]?.type !== "Literal" ||
          typeof node.arguments[0].value !== "string"
        ) {
          context.report({
            node: node.arguments[0] ?? node,
            messageId: "name",
          });
        }
      },
    };
  },
};
export default rule;
