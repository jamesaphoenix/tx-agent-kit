// @ts-check
import { fileContext, memberName, staticString } from "../context.mjs";

const ALLOWED_SCHEMA_PATH =
  /^packages\/domains\/[^/]+\/src\/schema(?:\.internal)?\.ts$/;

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
    if (/\.test\.[cm]?tsx?$/.test(path)) return {};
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
          ["sqliteTable", "pgTable", "table"].includes(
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
            ["sqliteTable", "pgTable", "table"].includes(
              memberName(callee) ?? "",
            ));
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
