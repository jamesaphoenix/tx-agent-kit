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
const TABLE_HELPERS = /^packages\/runtime\/src\/(?:providers\/[^/]+\/)?schema\.ts$/;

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
    const factories = new Set(),
      namespaces = new Set();
    for (const node of context.sourceCode.ast.body) {
      if (
        node.type !== "ImportDeclaration" ||
        ![
          "drizzle-orm/sqlite-core",
          "drizzle-orm/pg-core",
          "@tx-agent-kit/runtime/schema",
        ].includes(staticString(node.source) ?? "")
      )
        continue;
      for (const binding of node.specifiers) {
        if (binding.type === "ImportNamespaceSpecifier")
          namespaces.add(binding.local.name);
        if (
          binding.type === "ImportSpecifier" &&
          TABLE_FACTORIES.includes(
            binding.imported.type === "Identifier"
              ? binding.imported.name
              : binding.imported.value,
          )
        )
          factories.add(binding.local.name);
      }
    }
    return {
      CallExpression(node) {
        const callee = node.callee;
        const factory =
          (callee.type === "Identifier" && factories.has(callee.name)) ||
          (callee.type === "MemberExpression" &&
            callee.object.type === "Identifier" &&
            namespaces.has(callee.object.name) &&
            TABLE_FACTORIES.includes(memberName(callee) ?? ""));
        if (!factory) return;
        if (!ALLOWED_SCHEMA_PATH.test(path))
          context.report({ node, messageId: "location" });
        if (
          node.arguments[0]?.type !== "Literal" ||
          typeof node.arguments[0].value !== "string"
        )
          context.report({
            node: node.arguments[0] ?? node,
            messageId: "name",
          });
      },
    };
  },
};
export default rule;
