// @ts-check
import { fileContext } from "../context.mjs";
import {
  functionLabel,
  isActivityFile,
  isEffectContainerWrapper,
  isGeneratedFile,
  isRouteFile,
  isRouteHandlerCallback,
  isTestFile,
  measureSubstantiveLines,
} from "./function-utils.mjs";

const DEFAULT_MAX_LINES = 120;
const ROUTE_MAX_LINES = 60;
const ACTIVITY_MAX_LINES = 80;

/**
 * Resolve function line budget and tier description.
 * @param {string} path
 * @param {boolean} isRouteHandler
 */
function resolveFunctionLimit(path, isRouteHandler) {
  if (isRouteFile(path) || isRouteHandler) {
    return { maxLines: ROUTE_MAX_LINES, tier: "route handler" };
  }
  if (isActivityFile(path)) {
    return { maxLines: ACTIVITY_MAX_LINES, tier: "worker activity" };
  }
  return { maxLines: DEFAULT_MAX_LINES, tier: "function" };
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "suggestion",
    schema: [],
    docs: {
      description:
        "Cap substantive (non-blank, non-comment) lines per function while exempting outer Effect service/layer and HttpApiBuilder.group container wrappers.",
    },
    messages: {
      tooManyLines:
        "Function {{name}} has {{lines}} code lines, exceeding the {{tier}} limit of {{max}}. Extract cohesive domain or helper responsibilities instead of shallow step1/step2 slicing.",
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

      const routeHandler = isRouteHandlerCallback(node, ancestors);
      const { maxLines, tier } = resolveFunctionLimit(path, routeHandler);
      const { codeLines } = measureSubstantiveLines(
        context.sourceCode.getText(node),
        maxLines,
      );
      if (codeLines <= maxLines) return;

      context.report({
        node,
        messageId: "tooManyLines",
        data: {
          name: functionLabel(node, ancestors.at(-1)),
          lines: String(codeLines),
          max: String(maxLines),
          tier,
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
