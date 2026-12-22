// @ts-check
import { fileContext, staticString } from "../context.mjs";

const CONTRACT_HELPERS = new Set([
  "contract",
  "listContract",
  "bodyContract",
  "rootContract",
  "rootListContract",
  "rootQueryContract",
  "rootBodyContract",
]);

/** @type {import('../types.ts').Rule} */
export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      reason: "Surface exclusions require a nonempty, documented reason.",
      policy: "Declare an operation's contract with a literal object so its policy can be read.",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    if (!path.startsWith("packages/application/src/features/") || path.includes(".test."))
      return {};
    const contracts = new Set();
    for (const node of context.sourceCode.ast.body) {
      if (
        node.type !== "ImportDeclaration" ||
        !staticString(node.source)?.endsWith("/platform/contract")
      )
        continue;
      for (const specifier of node.specifiers)
        if (
          specifier.type === "ImportSpecifier" &&
          specifier.imported.type === "Identifier" &&
          CONTRACT_HELPERS.has(specifier.imported.name)
        )
          contracts.add(specifier.local.name);
    }
    return {
      // Types already require access and effects; only an exclusion's reason needs reading.
      CallExpression(node) {
        if (node.callee.type !== "Identifier" || !contracts.has(node.callee.name)) return;
        const definition = node.arguments.at(-1);
        if (definition?.type !== "ObjectExpression") {
          context.report({ node, messageId: "policy" });
          return;
        }
        for (const property of definition.properties) {
          if (
            property.type !== "Property" ||
            (property.key.type === "Identifier"
              ? property.key.name
              : staticString(property.key)) !== "surfaces"
          )
            continue;
          if (
            property.value.type !== "ObjectExpression" ||
            property.value.properties.some(
              (entry) =>
                entry.type !== "Property" || !staticString(entry.value)?.trim().length,
            )
          )
            context.report({ node: property, messageId: "reason" });
        }
      },
    };
  },
};
