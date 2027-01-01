// @ts-check
import { memberName } from "../context.mjs";

const GENERATED_PATTERNS = [
  /\.generated\.[^/]+$/,
  /(?:^|\/)generated\//,
  /\.d\.ts$/,
];

const TEST_PATTERNS = [/\.(?:test|spec)\.[^/]+$/];
const ROUTE_HANDLER_METHODS = new Set(["handle", "handleRaw"]);
const LAYER_CONTAINER_METHODS = new Set(["effect", "scoped"]);
const EFFECT_GEN_METHODS = new Set(["gen"]);
const GROUP_METHODS = new Set(["group"]);
const SKIP_AST_KEYS = new Set([
  "parent",
  "loc",
  "range",
  "start",
  "end",
  "tokens",
  "comments",
]);

/** @param {string} path */
export function isGeneratedFile(path) {
  return GENERATED_PATTERNS.some((pattern) => pattern.test(path));
}

/** @param {string} path */
export function isTestFile(path) {
  return TEST_PATTERNS.some((pattern) => pattern.test(path));
}

/** @param {string} path */
export function isRouteFile(path) {
  return path.startsWith("apps/api/src/routes/");
}

/** @param {string} path */
export function isActivityFile(path) {
  return (
    path === "apps/worker/src/activities.ts" ||
    path.startsWith("apps/worker/src/activities/")
  );
}

/** @param {import('../types.ts').AstNode | null | undefined} node */
export function isFunctionNode(node) {
  return (
    node?.type === "FunctionDeclaration" ||
    node?.type === "FunctionExpression" ||
    node?.type === "ArrowFunctionExpression"
  );
}

/**
 * Extract the AST body node of a function declaration, expression, or arrow function.
 * @param {import('../types.ts').AstNode} fnNode
 */
export function functionBody(fnNode) {
  if (
    fnNode.type === "FunctionDeclaration" ||
    fnNode.type === "FunctionExpression" ||
    fnNode.type === "ArrowFunctionExpression"
  ) {
    return fnNode.body;
  }
  return null;
}

/**
 * Visit every AST child node directly attached to `node`.
 * @param {import('../types.ts').AstNode} node
 * @param {(child: import('../types.ts').AstNode) => void} visit
 */
export function forEachAstChild(node, visit) {
  for (const [key, value] of Object.entries(node)) {
    if (SKIP_AST_KEYS.has(key) || value == null) continue;
    const candidates = Array.isArray(value) ? value : [value];
    for (const candidate of candidates) {
      if (candidate && typeof candidate === "object" && "type" in candidate) {
        visit(/** @type {import('../types.ts').AstNode} */ (candidate));
      }
    }
  }
}

/**
 * Check whether a CallExpression is `objectName.method(...)` where method is in `methods`.
 * @param {import('../types.ts').AstNode | null | undefined} node
 * @param {string} objectName
 * @param {ReadonlySet<string>} methods
 */
function isNamedMethodCall(node, objectName, methods) {
  if (node?.type !== "CallExpression" || node.callee.type !== "MemberExpression") {
    return false;
  }
  const method = memberName(node.callee);
  return (
    node.callee.object.type === "Identifier" &&
    node.callee.object.name === objectName &&
    method !== undefined &&
    methods.has(method)
  );
}

/** @param {import('../types.ts').AstNode | null | undefined} node */
const isEffectGenCall = (node) =>
  isNamedMethodCall(node, "Effect", EFFECT_GEN_METHODS);

/** @param {import('../types.ts').AstNode | null | undefined} node */
const isLayerContainerCall = (node) =>
  isNamedMethodCall(node, "Layer", LAYER_CONTAINER_METHODS);

/** @param {import('../types.ts').AstNode | null | undefined} node */
const isHttpApiGroupCall = (node) =>
  isNamedMethodCall(node, "HttpApiBuilder", GROUP_METHODS);

/** @param {import('../types.ts').AstNode | null | undefined} prop */
function isServiceMakeProperty(prop) {
  if (prop?.type !== "Property") return false;
  const key = prop.key;
  if (key.type === "Identifier" && key.name === "make") return true;
  return key.type === "Literal" && key.value === "make";
}

/** @param {import('../types.ts').AstNode | null | undefined} node */
const isContainerParent = (node) =>
  isLayerContainerCall(node) ||
  isHttpApiGroupCall(node) ||
  isServiceMakeProperty(node);

/**
 * True when `node` is an outer Effect container wrapper (`Layer.effect`, `Layer.scoped`,
 * `Context.Service` `{ make: Effect.gen(...) }`, or `HttpApiBuilder.group`) so multi-method
 * services and route groups are measured per method instead of as one outer block.
 * @param {import('../types.ts').AstNode} _node
 * @param {readonly import('../types.ts').AstNode[]} ancestors
 */
export function isEffectContainerWrapper(_node, ancestors) {
  const parent = ancestors.at(-1);
  if (!parent) return false;
  if (isContainerParent(parent)) return true;
  return isEffectGenCall(parent) && isContainerParent(ancestors.at(-2));
}

/** @param {import('../types.ts').AstNode | null | undefined} node */
function isRouteHandleCall(node) {
  if (node?.type !== "CallExpression" || node.callee.type !== "MemberExpression") {
    return false;
  }
  const method = memberName(node.callee);
  return method !== undefined && ROUTE_HANDLER_METHODS.has(method);
}

/**
 * True when `node` is a route `.handle(...)` / `.handleRaw(...)` callback (or the
 * `Effect.gen(function* () { ... })` directly returned by one).
 * @param {import('../types.ts').AstNode} _node
 * @param {readonly import('../types.ts').AstNode[]} ancestors
 */
export function isRouteHandlerCallback(_node, ancestors) {
  const parent = ancestors.at(-1);
  if (!parent) return false;
  if (isRouteHandleCall(parent)) return true;
  if (!isEffectGenCall(parent)) return false;

  const grandParent = ancestors.at(-2);
  if (isRouteHandleCall(grandParent)) return true;
  if (isFunctionNode(grandParent) && isRouteHandleCall(ancestors.at(-3))) {
    return true;
  }
  return (
    grandParent?.type === "ReturnStatement" &&
    isFunctionNode(ancestors.at(-4)) &&
    isRouteHandleCall(ancestors.at(-5))
  );
}

/**
 * Readable label for a function node in lint messages.
 * @param {import('../types.ts').AstNode} node
 * @param {import('../types.ts').AstNode | undefined} parent
 */
export function functionLabel(node, parent) {
  if ("id" in node && node.id && node.id.type === "Identifier") {
    return `'${node.id.name}'`;
  }
  if (parent?.type === "VariableDeclarator" && parent.id.type === "Identifier") {
    return `'${parent.id.name}'`;
  }
  if (
    (parent?.type === "Property" || parent?.type === "MethodDefinition") &&
    parent.key.type === "Identifier"
  ) {
    return `'${parent.key.name}'`;
  }
  return "anonymous function";
}

/**
 * Advance character index past one character inside a string literal.
 * @param {string} line
 * @param {number} index
 * @param {string} quote
 */
function advanceStringChar(line, index, quote) {
  const ch = line[index];
  if (ch === "\\") return { nextIndex: index + 2, quote };
  return { nextIndex: index + 1, quote: ch === quote ? null : quote };
}

/**
 * Step one token inside code mode (outside block comments and strings).
 * @param {string} line
 * @param {number} index
 */
function stepCodeToken(line, index) {
  const ch = line[index];
  const next = line[index + 1];
  if (ch === "/" && next === "/") return { stop: true, nextIndex: line.length, kind: /** @type {const} */ ("code"), quote: null, hasCode: false };
  if (ch === "/" && next === "*") return { stop: false, nextIndex: index + 2, kind: /** @type {const} */ ("block"), quote: null, hasCode: false };
  if (ch === "'" || ch === '"' || ch === "`") return { stop: false, nextIndex: index + 1, kind: /** @type {const} */ ("string"), quote: ch, hasCode: true };
  const hasCode = ch !== undefined && !/\s/.test(ch);
  return { stop: false, nextIndex: index + 1, kind: /** @type {const} */ ("code"), quote: null, hasCode };
}

/**
 * Step a discriminated-union scanner state by one token on `line`.
 * @param {{ kind: "code" } | { kind: "block" } | { kind: "string", quote: string }} state
 * @param {string} line
 * @param {number} index
 */
function stepLineScanner(state, line, index) {
  switch (state.kind) {
    case "block": {
      const closed = line[index] === "*" && line[index + 1] === "/";
      return {
        state: closed ? /** @type {const} */ ({ kind: "code" }) : state,
        nextIndex: index + (closed ? 2 : 1),
        hasCode: false,
        stop: false,
      };
    }
    case "string": {
      const step = advanceStringChar(line, index, state.quote);
      return {
        state:
          step.quote === null
            ? /** @type {const} */ ({ kind: "code" })
            : { kind: /** @type {const} */ ("string"), quote: step.quote },
        nextIndex: step.nextIndex,
        hasCode: true,
        stop: false,
      };
    }
    case "code": {
      const step = stepCodeToken(line, index);
      const nextState =
        step.kind === "string" && step.quote !== null
          ? { kind: /** @type {const} */ ("string"), quote: step.quote }
          : { kind: step.kind === "block" ? /** @type {const} */ ("block") : /** @type {const} */ ("code") };
      return {
        state: nextState,
        nextIndex: step.nextIndex,
        hasCode: step.hasCode,
        stop: step.stop,
      };
    }
  }
}

/**
 * Scan one line for substantive code while tracking block comments and strings.
 * @param {string} line
 * @param {boolean} startInBlockComment
 */
export function scanLineForCode(line, startInBlockComment) {
  /** @type {{ kind: "code" } | { kind: "block" } | { kind: "string", quote: string }} */
  let state = startInBlockComment ? { kind: "block" } : { kind: "code" };
  let hasCode = false;
  let j = 0;

  while (j < line.length) {
    const step = stepLineScanner(state, line, j);
    if (step.hasCode) hasCode = true;
    state = step.state;
    j = step.nextIndex;
    if (step.stop) break;
  }

  return { hasCode, inBlockComment: state.kind === "block" };
}

/**
 * Count substantive (non-blank, non-comment) code lines in `text`.
 * @param {string} text
 * @param {number} maxLines
 */
export function measureSubstantiveLines(text, maxLines) {
  const rawLines = text.split(/\r?\n/);
  let inBlockComment = false;
  let codeLines = 0;
  let breachLine = 1;

  for (let i = 0; i < rawLines.length; i++) {
    const scan = scanLineForCode(rawLines[i] ?? "", inBlockComment);
    inBlockComment = scan.inBlockComment;
    if (scan.hasCode) {
      codeLines += 1;
      if (codeLines === maxLines + 1) {
        breachLine = i + 1;
      }
    }
  }

  return { codeLines, breachLine };
}
