// @ts-check
import { fileContext } from "../context.mjs";
import {
  forEachAstChild,
  functionBody,
  functionLabel,
  isEffectContainerWrapper,
  isFunctionNode,
  isGeneratedFile,
  isRouteFile,
  isRouteHandlerCallback,
  isTestFile,
} from "./function-utils.mjs";

const DEFAULT_MAX_STATEMENTS = 35;
const ROUTE_MAX_STATEMENTS = 20;

const STATEMENT_TYPES = new Set([
  "BreakStatement",
  "ContinueStatement",
  "DebuggerStatement",
  "DoWhileStatement",
  "ExpressionStatement",
  "ForInStatement",
  "ForOfStatement",
  "ForStatement",
  "IfStatement",
  "LabeledStatement",
  "ReturnStatement",
  "SwitchStatement",
  "ThrowStatement",
  "TryStatement",
  "VariableDeclaration",
  "WhileStatement",
  "WithStatement",
  "FunctionDeclaration",
  "ClassDeclaration",
]);

/**
 * True when `node` is the loop variable declaration header inside a `for`/`for..in`/`for..of`.
 * @param {import('../types.ts').AstNode} node
 * @param {import('../types.ts').AstNode | undefined} parent
 */
function isLoopHeaderDeclaration(node, parent) {
  if (node.type !== "VariableDeclaration" || !parent) return false;
  if (parent.type === "ForStatement") return parent.init === node;
  if (parent.type === "ForInStatement" || parent.type === "ForOfStatement") {
    return parent.left === node;
  }
  return false;
}

/**
 * Count statements in a function's own body (matching ESLint max-statements semantics,
 * without descending into nested function bodies).
 * @param {import('../types.ts').AstNode} fnNode
 */
export function countFunctionStatements(fnNode) {
  const body = functionBody(fnNode);
  if (!body) return 0;
  if (body.type !== "BlockStatement") return 1;

  let count = 0;

  /**
   * @param {import('../types.ts').AstNode} node
   * @param {import('../types.ts').AstNode | undefined} parent
   */
  const walk = (node, parent) => {
    if (STATEMENT_TYPES.has(node.type) && !isLoopHeaderDeclaration(node, parent)) {
      count += 1;
    }
    if (node !== fnNode && isFunctionNode(node)) return;
    forEachAstChild(node, (child) => walk(child, node));
  };

  for (const statement of body.body) {
    walk(statement, body);
  }

  return count;
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "suggestion",
    schema: [],
    docs: {
      description:
        "Cap statement count per function (<= 35 default, <= 20 in route handlers) to prevent line-packing while exempting Effect service/layer container wrappers.",
    },
    messages: {
      tooManyStatements:
        "Function {{name}} has {{count}} statements (maximum {{max}} for {{tier}}). Split cohesive sub-tasks into focused helpers rather than packing statements.",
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

      const isRoute = isRouteFile(path) || isRouteHandlerCallback(node, ancestors);
      const max = isRoute ? ROUTE_MAX_STATEMENTS : DEFAULT_MAX_STATEMENTS;
      const count = countFunctionStatements(node);
      if (count <= max) return;

      context.report({
        node,
        messageId: "tooManyStatements",
        data: {
          name: functionLabel(node, ancestors.at(-1)),
          count: String(count),
          max: String(max),
          tier: isRoute ? "route handler" : "function",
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
