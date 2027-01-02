// @ts-check
import { fileContext, memberName, staticString } from "../context.mjs";
import { isGeneratedFile, isTestFile } from "./function-utils.mjs";

const SERVER_PREFIXES = [
  "apps/api/src/",
  "apps/worker/src/",
  "packages/domains/",
  "packages/application/",
];

const TRUSTED_URL_HELPER =
  /^(?:validate|assert|parse|build|resolve|sanitize|safe).*Url$|^validatedUrl$|^requestTarget$/i;

const STATIC_ORIGIN_PREFIX = /^https?:\/\/[^/?#]+\//;

/** @param {string} path */
function isServerSource(path) {
  if (isGeneratedFile(path) || isTestFile(path)) return false;
  if (path.endsWith("/testing.ts") || path.includes("/testing/")) return false;
  return SERVER_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/** @param {import('../types.ts').AstNode} node */
function isFetchCall(node) {
  if (node.type !== "CallExpression") return false;
  if (node.callee.type === "Identifier" && node.callee.name === "fetch") {
    return true;
  }
  return (
    node.callee.type === "MemberExpression" &&
    node.callee.object.type === "Identifier" &&
    node.callee.object.name === "globalThis" &&
    memberName(node.callee) === "fetch"
  );
}

/** @param {import('../types.ts').AstNode} callee */
function callExpressionName(callee) {
  if (callee.type === "Identifier") return callee.name;
  if (callee.type === "MemberExpression") return memberName(callee);
  return undefined;
}

/**
 * True when an AST expression is statically safe as a fetch target:
 * - string literal or static template literal
 * - template literal with a fixed static scheme+host+slash prefix (origin cannot be hijacked)
 * - `new Request(...)`
 * - call to a validated URL helper (`validateExternalUrl(...)`, `requestTarget(...)`, etc.)
 * @param {import('../types.ts').AstNode | null | undefined} expr
 */
function isSafeUrlExpression(expr) {
  if (!expr) return false;
  if (staticString(expr) !== undefined) return true;
  if (expr.type === "TemplateLiteral") {
    const firstQuasi = expr.quasis[0]?.value.cooked ?? "";
    return STATIC_ORIGIN_PREFIX.test(firstQuasi);
  }
  if (
    expr.type === "NewExpression" &&
    expr.callee.type === "Identifier" &&
    expr.callee.name === "Request"
  ) {
    return true;
  }
  if (expr.type === "CallExpression") {
    const calleeName = callExpressionName(expr.callee);
    if (calleeName && TRUSTED_URL_HELPER.test(calleeName)) return true;
  }
  return false;
}

/**
 * True when a parameter or variable declaration has an explicit `: Request` type annotation.
 * @param {import('../types.ts').AstNode | null | undefined} id
 */
function hasRequestTypeAnnotation(id) {
  if (!id || !("typeAnnotation" in id) || !id.typeAnnotation) return false;
  const inner =
    id.typeAnnotation.type === "TSTypeAnnotation"
      ? id.typeAnnotation.typeAnnotation
      : undefined;
  return (
    inner?.type === "TSTypeReference" &&
    inner.typeName.type === "Identifier" &&
    inner.typeName.name === "Request"
  );
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Guard against outbound SSRF by rejecting server-side fetch(dynamicTarget) unless the target is a static literal, fixed-origin template, validated URL helper, or Request.",
    },
    messages: {
      unvalidatedFetch:
        "Server-side fetch() target must be a static URL literal, a fixed-origin template, a validated URL helper (e.g. validateExternalUrl()), or a Request to prevent SSRF.",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    if (!isServerSource(path)) return {};

    /** @type {Set<string>} */
    const safeIdentifiers = new Set();

    /** @param {readonly import('../types.ts').AstNode[]} params */
    const trackRequestParams = (params) => {
      for (const param of params) {
        if (param.type === "Identifier" && hasRequestTypeAnnotation(param)) {
          safeIdentifiers.add(param.name);
        }
      }
    };

    return {
      FunctionDeclaration(node) {
        trackRequestParams(node.params);
      },
      FunctionExpression(node) {
        trackRequestParams(node.params);
      },
      ArrowFunctionExpression(node) {
        trackRequestParams(node.params);
      },
      VariableDeclarator(node) {
        if (node.id.type !== "Identifier") return;
        if (hasRequestTypeAnnotation(node.id) || isSafeUrlExpression(node.init)) {
          safeIdentifiers.add(node.id.name);
        }
      },
      CallExpression(node) {
        if (!isFetchCall(node)) return;
        const target = node.arguments[0];
        if (!target) return;
        if (isSafeUrlExpression(target)) return;
        if (target.type === "Identifier" && safeIdentifiers.has(target.name)) {
          return;
        }
        context.report({ node: target, messageId: "unvalidatedFetch" });
      },
    };
  },
};

export default rule;
