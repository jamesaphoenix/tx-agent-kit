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

const DEFAULT_MAX_COMPLEXITY = 15;
const ROUTE_MAX_COMPLEXITY = 10;

const LOOP_TYPES = new Set([
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
]);

/**
 * @typedef {{
 *   readonly selfName: string | undefined;
 *   readonly walk: (child: import('../types.ts').AstNode | null | undefined, parent: import('../types.ts').AstNode, nesting: number) => number;
 * }} ScoreWalker
 */

/**
 * Resolve function identifier name for direct recursion detection.
 * @param {import('../types.ts').AstNode} fnNode
 * @param {import('../types.ts').AstNode | undefined} parent
 */
function ownFunctionName(fnNode, parent) {
  if ("id" in fnNode && fnNode.id && fnNode.id.type === "Identifier") {
    return fnNode.id.name;
  }
  if (parent?.type === "VariableDeclarator" && parent.id.type === "Identifier") {
    return parent.id.name;
  }
  return undefined;
}

/**
 * Score an `IfStatement` and walk its test, consequent, and optional else/else-if chain.
 * @param {Extract<import('../types.ts').AstNode, { type: "IfStatement" }>} node
 * @param {import('../types.ts').AstNode | undefined} parent
 * @param {number} nesting
 * @param {ScoreWalker} walker
 */
function scoreIfStatement(node, parent, nesting, walker) {
  const isElseIf = parent?.type === "IfStatement" && parent.alternate === node;
  let total = isElseIf ? 1 : 1 + nesting;
  total += walker.walk(node.test, node, nesting);
  total += walker.walk(node.consequent, node, nesting + 1);
  if (!node.alternate) return total;
  if (node.alternate.type === "IfStatement") {
    return total + walker.walk(node.alternate, node, nesting);
  }
  return total + 1 + walker.walk(node.alternate, node, nesting + 1);
}

/**
 * Score a loop node and walk its children with incremented nesting on its body.
 * @param {import('../types.ts').AstNode} node
 * @param {number} nesting
 * @param {ScoreWalker} walker
 */
function scoreLoopNode(node, nesting, walker) {
  let total = 1 + nesting;
  forEachAstChild(node, (child) => {
    const nextNesting =
      "body" in node && child === node.body ? nesting + 1 : nesting;
    total += walker.walk(child, node, nextNesting);
  });
  return total;
}

/**
 * Score a default AST node (recursion check + recursive child walk).
 * @param {import('../types.ts').AstNode} node
 * @param {number} nesting
 * @param {ScoreWalker} walker
 */
function scoreChildrenAndRecursion(node, nesting, walker) {
  const isSelfCall =
    walker.selfName !== undefined &&
    node.type === "CallExpression" &&
    node.callee.type === "Identifier" &&
    node.callee.name === walker.selfName;
  let total = isSelfCall ? 1 : 0;
  forEachAstChild(node, (child) => {
    total += walker.walk(child, node, nesting);
  });
  return total;
}

/**
 * Score a single AST node for SonarSource cognitive complexity.
 * @param {import('../types.ts').AstNode} node
 * @param {import('../types.ts').AstNode | undefined} parent
 * @param {number} nesting
 * @param {ScoreWalker} walker
 */
function scoreNode(node, parent, nesting, walker) {
  if (LOOP_TYPES.has(node.type)) {
    return scoreLoopNode(node, nesting, walker);
  }
  switch (node.type) {
    case "IfStatement":
      return scoreIfStatement(node, parent, nesting, walker);
    case "SwitchStatement": {
      let total = 1 + nesting + walker.walk(node.discriminant, node, nesting);
      for (const switchCase of node.cases) {
        total += walker.walk(switchCase, node, nesting + 1);
      }
      return total;
    }
    case "CatchClause":
      return 1 + nesting + walker.walk(node.body, node, nesting + 1);
    case "ConditionalExpression":
      return (
        1 +
        nesting +
        walker.walk(node.test, node, nesting) +
        walker.walk(node.consequent, node, nesting + 1) +
        walker.walk(node.alternate, node, nesting + 1)
      );
    case "LogicalExpression": {
      const sameOp =
        parent?.type === "LogicalExpression" && parent.operator === node.operator;
      return (
        (sameOp ? 0 : 1) +
        walker.walk(node.left, node, nesting) +
        walker.walk(node.right, node, nesting)
      );
    }
    case "BreakStatement":
    case "ContinueStatement":
      return node.label ? 1 : 0;
    default:
      return scoreChildrenAndRecursion(node, nesting, walker);
  }
}

/**
 * Compute SonarSource cognitive complexity for a single function's own body.
 * @param {import('../types.ts').AstNode} fnNode
 * @param {string | undefined} selfName
 */
export function computeCognitiveComplexity(fnNode, selfName) {
  /** @type {ScoreWalker} */
  const walker = {
    selfName,
    walk: (node, parent, nesting) => {
      if (!node) return 0;
      if (node !== fnNode && isFunctionNode(node)) return 0;
      return scoreNode(node, parent, nesting, walker);
    },
  };

  const body = functionBody(fnNode);
  return body ? walker.walk(body, fnNode, 0) : 0;
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "suggestion",
    schema: [],
    docs: {
      description:
        "Enforce SonarSource cognitive complexity limits (<= 15 default, <= 10 in route handlers) to prevent deep nesting and tangled branching.",
    },
    messages: {
      tooComplex:
        "Function {{name}} has cognitive complexity {{score}} (maximum {{max}} for {{tier}}). Flatten control flow with early returns, discriminated-union switches, or cohesive domain helpers.",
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

      const parent = ancestors.at(-1);
      const isRoute = isRouteFile(path) || isRouteHandlerCallback(node, ancestors);
      const max = isRoute ? ROUTE_MAX_COMPLEXITY : DEFAULT_MAX_COMPLEXITY;
      const score = computeCognitiveComplexity(node, ownFunctionName(node, parent));
      if (score <= max) return;

      context.report({
        node,
        messageId: "tooComplex",
        data: {
          name: functionLabel(node, parent),
          score: String(score),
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
