// @ts-check
import { fileContext, memberName } from "../context.mjs";

/** @typedef {import("../types.ts").AstNode} AstNode */

/**
 * Data that enters the program is decoded with an Effect Schema, never by hand. JSON.parse and
 * `.json<T>()` hand back a type nobody checked, and a guard that tests fields one by one is a
 * second definition of the shape that drifts from the schema. Tests may JSON.parse to compare
 * output. Modules still to convert are listed in the rule's `legacy` option;
 * legacy-lists.test.ts keeps that list shrinking.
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
      description:
        "Decode external data with an Effect Schema instead of JSON.parse, response.json<T>() or a hand-written guard.",
    },
    messages: {
      parse:
        "JSON.parse returns an unchecked any. Decode the text with Schema.fromJsonString(YourSchema).",
      json:
        "json<T>() asserts a type without checking it. Decode the body with Schema.decodeUnknown*(YourSchema).",
      promise:
        "json() is a promise of any, so passing it on lets it become any type. Decode it where it is awaited, or read text() and decode with Schema.fromJsonString(YourSchema).",
      guard:
        "Do not check fields by hand in a type guard. Define the shape as a Schema and use Schema.is(YourSchema).",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    const option = context.options[0];
    const listed =
      typeof option === "object" && option !== null && !Array.isArray(option)
        ? option.legacy
        : undefined;
    if (Array.isArray(listed) && listed.includes(path)) return {};
    // Plain JavaScript tooling runs without a build, so it cannot assume Effect is installed.
    const typescript = /\.[cm]?tsx?$/.test(path);
    const testFile = /\.test\.[cm]?tsx?$/.test(path);

    /**
     * The parameter narrowed by the nearest function, when that function is a type guard.
     * @param {AstNode} node
     */
    const guardedParameter = (node) => {
      const ancestors = /** @type {AstNode[]} */ (context.sourceCode.getAncestors(node));
      const fn = ancestors.reverse().find(
        (ancestor) =>
          ancestor.type === "FunctionDeclaration" ||
          ancestor.type === "FunctionExpression" ||
          ancestor.type === "ArrowFunctionExpression",
      );
      if (!fn || !("returnType" in fn)) return undefined;
      const annotation = fn.returnType?.typeAnnotation;
      return annotation?.type === "TSTypePredicate" &&
        annotation.parameterName.type === "Identifier"
        ? annotation.parameterName.name
        : undefined;
    };
    /** @param {AstNode} node @param {string} name */
    const isField = (node, name) => {
      let object = node;
      while (object.type === "MemberExpression") object = object.object;
      return (
        node.type === "MemberExpression" &&
        object.type === "Identifier" &&
        object.name === name
      );
    };

    return {
      CallExpression(node) {
        if (!typescript || node.callee.type !== "MemberExpression") return;
        const method = memberName(node.callee);
        const receiver = node.callee.object;
        if (
          !testFile &&
          method === "parse" &&
          receiver.type === "Identifier" &&
          receiver.name === "JSON"
        )
          context.report({ node, messageId: "parse" });
        if (method === "json" && "typeArguments" in node && node.typeArguments)
          context.report({ node, messageId: "json" });
        // no-unsafe-* checks an awaited any, but not a promise of one.
        else if (
          !testFile &&
          method === "json" &&
          node.arguments.length === 0 &&
          node.parent.type !== "AwaitExpression"
        )
          context.report({ node, messageId: "promise" });
      },
      UnaryExpression(node) {
        if (node.operator !== "typeof") return;
        const name = guardedParameter(node);
        if (name !== undefined && isField(node.argument, name))
          context.report({ node, messageId: "guard" });
      },
      BinaryExpression(node) {
        if (node.operator !== "in" || node.right.type !== "Identifier") return;
        if (node.right.name === guardedParameter(node))
          context.report({ node, messageId: "guard" });
      },
    };
  },
};

export default rule;
