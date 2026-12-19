// @ts-check
import { fileContext, staticString } from "../context.mjs";
/** @type {import('../types.ts').Rule} */
export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      effects:
        "Declare readOnly, billable, destructive and idempotent as explicit booleans on every operation.",
      reason: "Surface exclusions require a nonempty, documented reason.",
      policy: "Declare operation policy with a literal options object.",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    if (
      !path.startsWith("packages/application/src/operations/") ||
      path.includes(".test.")
    )
      return {};
    const names = new Set();
    for (const node of context.sourceCode.ast.body)
      if (
        node.type === "ImportDeclaration" &&
        staticString(node.source)?.endsWith("/operation")
      )
        for (const specifier of node.specifiers)
          if (
            specifier.type === "ImportSpecifier" &&
            specifier.imported.type === "Identifier" &&
            specifier.imported.name === "op"
          )
            names.add(specifier.local.name);
    return {
      CallExpression(node) {
        if (node.callee.type !== "Identifier" || !names.has(node.callee.name))
          return;
        const options = node.arguments[7];
        if (options?.type !== "ObjectExpression") {
          context.report({ node, messageId: "policy" });
          return;
        }
        const effects = options.properties.find(
          (property) =>
            property.type === "Property" &&
            (property.key.type === "Identifier"
              ? property.key.name
              : staticString(property.key)) === "effects",
        );
        if (
          effects?.type !== "Property" ||
          effects.value.type !== "ObjectExpression" ||
          !["readOnly", "billable", "destructive", "idempotent"].every(
            (name) =>
              effects.value.type === "ObjectExpression" &&
              effects.value.properties.some(
                (property) =>
                  property.type === "Property" &&
                  (property.key.type === "Identifier"
                    ? property.key.name
                    : staticString(property.key)) === name &&
                  property.value.type === "Literal" &&
                  typeof property.value.value === "boolean",
              ),
          )
        )
          context.report({ node, messageId: "effects" });
        for (const property of options.properties) {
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
                entry.type !== "Property" ||
                !staticString(entry.value)?.trim().length,
            )
          )
            context.report({ node: property, messageId: "reason" });
        }
      },
    };
  },
};
