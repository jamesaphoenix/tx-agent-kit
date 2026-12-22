// @ts-check
import { fileContext } from "../context.mjs";

/** @typedef {import("../types.ts").AstNode} AstNode */

// The one module that may write type predicates, for narrowing TypeScript cannot infer.
const PREDICATE_FILE = "packages/query/src/narrow.ts";

/**
 * Declarations that tell the compiler to believe a type it never checked. They do the same damage
 * as `as User` without containing an assertion. TypeScript infers `value is X` for a guard whose
 * body proves it, so leaving the annotation out keeps the narrowing and has the compiler check it.
 * The rule's `legacy` option lists the files whose overloads a library's shape requires; it covers
 * overloads only, and legacy-lists.test.ts keeps it shrinking.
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
        "Forbid written type predicates, definite assignment, function overloads and ambient values.",
    },
    messages: {
      predicate:
        "The compiler does not check a written type predicate. Drop the annotation so TypeScript infers it from the body, use Schema.is(YourSchema), or narrow with isReadonlyArray and isJsonObject.",
      definite:
        "`!` on a declaration hides a value that may be unset. Initialise it, or include undefined in its type.",
      overload:
        "The compiler does not check overloads against the implementation. Use one signature: a union, a generic or separate functions.",
      ambient:
        "`declare` invents a value without checking that it exists. Import the real value, or decode it with a Schema.",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    const option = context.options[0];
    const listed =
      typeof option === "object" && option !== null && !Array.isArray(option)
        ? option.legacy
        : undefined;
    const overloadsAllowed = Array.isArray(listed) && listed.includes(path);
    /** @param {AstNode} node */
    const inGlobalBlock = (node) =>
      /** @type {AstNode[]} */ (context.sourceCode.getAncestors(node)).some(
        (ancestor) => ancestor.type === "TSModuleDeclaration",
      );
    return {
      TSTypePredicate(node) {
        if (path !== PREDICATE_FILE)
          context.report({ node, messageId: "predicate" });
      },
      VariableDeclarator(node) {
        if ("definite" in node && node.definite)
          context.report({ node, messageId: "definite" });
      },
      PropertyDefinition(node) {
        if ("definite" in node && node.definite)
          context.report({ node, messageId: "definite" });
        if ("declare" in node && node.declare)
          context.report({ node, messageId: "ambient" });
      },
      VariableDeclaration(node) {
        if (("declare" in node && node.declare) || inGlobalBlock(node))
          context.report({ node, messageId: "ambient" });
      },
      ClassDeclaration(node) {
        if ("declare" in node && node.declare)
          context.report({ node, messageId: "ambient" });
      },
      TSDeclareFunction(node) {
        const ambient = ("declare" in node && node.declare) || inGlobalBlock(node);
        if (ambient) context.report({ node, messageId: "ambient" });
        else if (!overloadsAllowed)
          context.report({ node, messageId: "overload" });
      },
      MethodDefinition(node) {
        if (
          !overloadsAllowed &&
          node.value.type === "TSEmptyBodyFunctionExpression"
        )
          context.report({ node, messageId: "overload" });
      },
    };
  },
};

export default rule;
