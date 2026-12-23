// @ts-check
import { memberName } from "../context.mjs";

const BANNED = ["Unknown", "Any"];

/**
 * `unknown` leaves every reader to find out what a value is. Data from outside is JSON until a
 * schema has decoded it, so there is always a type that says more.
 * @type {import('../types.ts').Rule}
 */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description: "Ban the type unknown, and Effect's Schema.Unknown and Schema.Any.",
    },
    messages: {
      type: "Say what the value is. Use the decoded type, or Schema.Json while nobody has decoded it yet.",
      schema:
        "This schema accepts everything, so it checks nothing. Define the shape, or use Schema.Json.",
    },
  },
  create(context) {
    const schemaNames = new Set(["Schema"]);
    return {
      TSUnknownKeyword(node) {
        context.report({ node, messageId: "type" });
      },
      ImportDeclaration(node) {
        const module = node.source.value;
        if (module !== "effect" && module !== "effect/Schema") return;
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier" && module === "effect/Schema")
            schemaNames.add(specifier.local.name);
          if (specifier.type !== "ImportSpecifier" || specifier.imported.type !== "Identifier")
            continue;
          const { name } = specifier.imported;
          if (module === "effect" && name === "Schema") schemaNames.add(specifier.local.name);
          if (module === "effect/Schema" && BANNED.includes(name))
            context.report({ node: specifier, messageId: "schema" });
        }
      },
      MemberExpression(node) {
        if (
          node.object.type === "Identifier" &&
          schemaNames.has(node.object.name) &&
          BANNED.includes(memberName(node) ?? "")
        )
          context.report({ node, messageId: "schema" });
      },
    };
  },
};

export default rule;
