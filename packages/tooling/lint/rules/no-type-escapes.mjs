// @ts-check
import { fileContext } from "../context.mjs";

/** @typedef {import("../types.ts").AstNode} AstNode */

// The one module that may write type predicates, for narrowing TypeScript cannot infer.
const PREDICATE_FILE = "packages/query/src/narrow.ts";

// Effect's `cast<A, B>` and `hole<T>` return any type the caller names.
const EFFECT_MODULES = ["effect", "effect/Function"];
const EFFECT_CASTS = ["cast", "hole"];

/** @param {unknown} source */
const isEffectModule = (source) =>
  typeof source === "string" && EFFECT_MODULES.includes(source);

/** @param {string} name */
const exposesCast = (name) => EFFECT_CASTS.includes(name) || name === "Function";

/** @param {{ type: string; name?: string; value?: unknown }} node */
const exportedName = (node) =>
  node.type === "Identifier" ? (node.name ?? "") : String(node.value);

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
        "Forbid written type predicates, definite assignment, function overloads, ambient values and Effect's cast helpers.",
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
      cast: "Effect's `cast` and `hole` are type assertions under another name. Decode with a Schema or narrow with a check, and import other Effect functions by name.",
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
      ImportDeclaration(node) {
        if (!isEffectModule(node.source.value)) return;
        for (const specifier of node.specifiers) {
          if (
            specifier.type !== "ImportSpecifier" ||
            exposesCast(exportedName(specifier.imported))
          )
            context.report({ node: specifier, messageId: "cast" });
        }
      },
      ExportNamedDeclaration(node) {
        if (!isEffectModule(node.source?.value)) return;
        for (const specifier of node.specifiers)
          if (exposesCast(exportedName(specifier.local)))
            context.report({ node: specifier, messageId: "cast" });
      },
      ExportAllDeclaration(node) {
        if (isEffectModule(node.source.value))
          context.report({ node, messageId: "cast" });
      },
      ImportExpression(node) {
        if (node.source.type === "Literal" && isEffectModule(node.source.value))
          context.report({ node, messageId: "cast" });
      },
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
