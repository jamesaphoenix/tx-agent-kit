// @ts-check
import { fileContext } from "../context.mjs";
import {
  forEachAstChild,
  functionBody,
  functionLabel,
  isEffectContainerWrapper,
  isFunctionNode,
  isGeneratedFile,
  isTestFile,
} from "./function-utils.mjs";

const MAX_MUTABLE_BINDINGS = 4;

/**
 * Count mutable `let` / `var` declarators in a function's own scope (excluding `for (let i = 0; ...)`
 * counters and not descending into nested functions).
 * @param {import('../types.ts').AstNode} fnNode
 */
export function countMutableBindings(fnNode) {
  const body = functionBody(fnNode);
  if (!body) return 0;

  let count = 0;

  /**
   * @param {import('../types.ts').AstNode} node
   * @param {import('../types.ts').AstNode | undefined} parent
   */
  const walk = (node, parent) => {
    if (node !== fnNode && isFunctionNode(node)) return;
    if (
      node.type === "VariableDeclaration" &&
      (node.kind === "let" || node.kind === "var")
    ) {
      const isForIndexInit =
        parent?.type === "ForStatement" && parent.init === node;
      if (!isForIndexInit) {
        count += node.declarations.length;
      }
    }
    forEachAstChild(node, (child) => walk(child, node));
  };

  walk(body, fnNode);
  return count;
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "suggestion",
    schema: [],
    docs: {
      description:
        "Cap mutable `let`/`var` bindings per function scope (<= 4) to steer code toward discriminated-union state machines instead of flag soup.",
    },
    messages: {
      tooManyMutable:
        "Function {{name}} declares {{count}} mutable bindings (maximum {{max}}). Model multi-step state with a discriminated union state machine or extract a focused stateful class instead of closure `let` flag soup.",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    if (isGeneratedFile(path) || isTestFile(path)) {
      return {};
    }

    /** @param {import('../types.ts').AstNode} node */
    const check = (node) => {
      const ancestors = /** @type {import('../types.ts').AstNode[]} */ (
        context.sourceCode.getAncestors(node)
      );
      if (isEffectContainerWrapper(node, ancestors)) return;

      const count = countMutableBindings(node);
      if (count <= MAX_MUTABLE_BINDINGS) return;

      context.report({
        node,
        messageId: "tooManyMutable",
        data: {
          name: functionLabel(node, ancestors.at(-1)),
          count: String(count),
          max: String(MAX_MUTABLE_BINDINGS),
        },
      });
    };

    return {
      FunctionDeclaration: check,
      FunctionExpression: check,
      ArrowFunctionExpression: check,
    };
  },
};

export default rule;
