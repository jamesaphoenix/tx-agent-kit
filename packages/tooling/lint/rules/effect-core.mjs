// @ts-check
import { fileContext, memberName, staticString } from "../context.mjs";

/** @param {string} path */
function isEffectCoreFile(path) {
  if (/\.test\.[cm]?tsx?$/.test(path)) return false;
  if (/^packages\/domains\/[^/]+\/src\//.test(path)) return true;
  return (
    path.startsWith("packages/application/src/") && !path.endsWith("/auth.ts")
  );
}

/** @param {import('../types.ts').AstNode} binding */
function importedNameOf(binding) {
  if (binding.type !== "ImportSpecifier") return undefined;
  return binding.imported.type === "Identifier"
    ? binding.imported.name
    : binding.imported.value;
}

/**
 * @param {string} source
 * @param {import('../types.ts').AstNode} binding
 * @param {{ effectNames: Set<string>; runtimeNamespaces: Set<string>; runners: Set<string> }} bindings
 */
function recordEffectBinding(source, binding, bindings) {
  if (binding.type === "ImportNamespaceSpecifier") {
    if (source === "effect/Effect") bindings.effectNames.add(binding.local.name);
    else if (source === "@tx-agent-kit/runtime") {
      bindings.runtimeNamespaces.add(binding.local.name);
    }
    return;
  }
  if (binding.type !== "ImportSpecifier") return;
  const importedName = importedNameOf(binding);
  if (source === "effect" && importedName === "Effect") {
    bindings.effectNames.add(binding.local.name);
  } else if (source === "effect/Effect" && importedName?.startsWith("run")) {
    bindings.runners.add(binding.local.name);
  } else if (source === "@tx-agent-kit/runtime" && importedName === "run") {
    bindings.runners.add(binding.local.name);
  }
}

/** @param {readonly import('../types.ts').AstNode[]} body */
function collectEffectBindings(body) {
  const bindings = {
    effectNames: new Set(["Effect"]),
    runtimeNamespaces: /** @type {Set<string>} */ (new Set()),
    runners: /** @type {Set<string>} */ (new Set()),
  };
  for (const node of body) {
    if (node.type !== "ImportDeclaration") continue;
    const source = staticString(node.source);
    if (!source) continue;
    for (const binding of node.specifiers) {
      recordEffectBinding(source, binding, bindings);
    }
  }
  return bindings;
}

/** @param {import('../types.ts').AstNode} callee */
function isPromiseConstructor(callee) {
  if (callee.type === "Identifier") return callee.name === "Promise";
  return (
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    callee.object.name === "globalThis" &&
    memberName(callee) === "Promise"
  );
}

/**
 * @param {import('../types.ts').AstNode} callee
 * @param {{ effectNames: Set<string>; runtimeNamespaces: Set<string>; runners: Set<string> }} bindings
 */
function isEffectRunCall(callee, bindings) {
  if (callee.type === "Identifier") return bindings.runners.has(callee.name);
  if (
    callee.type !== "MemberExpression" ||
    callee.object.type !== "Identifier"
  ) {
    return false;
  }
  const method = memberName(callee);
  return (
    (bindings.effectNames.has(callee.object.name) &&
      Boolean(method?.startsWith("run"))) ||
    (bindings.runtimeNamespaces.has(callee.object.name) && method === "run")
  );
}

/**
 * Better Auth's createAuth({...}) Promise callbacks in application.ts sit at the vendor boundary.
 * @param {string} path
 * @param {import('../types.ts').RuleContext} context
 * @param {import('../types.ts').AstNode} node
 */
function isAllowedCreateAuthBoundary(path, context, node) {
  if (path !== "packages/application/src/application.ts") return false;
  const ancestors = /** @type {import("../types.ts").AstNode[]} */ (
    context.sourceCode.getAncestors(node)
  );
  const insideCreateAuth = ancestors.some(
    (ancestor) =>
      ancestor.type === "CallExpression" &&
      ancestor.callee.type === "Identifier" &&
      ancestor.callee.name === "createAuth",
  );
  const insideEffectGen = ancestors.some(
    (ancestor) =>
      ancestor.type === "CallExpression" &&
      ancestor.callee.type === "MemberExpression" &&
      memberName(ancestor.callee) === "gen",
  );
  return insideCreateAuth && !insideEffectGen;
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Preserve typed Effect failures, ban raw Promises, and run Effects only at platform boundaries.",
    },
    messages: {
      throw: "Use a typed Effect failure instead of throwing in Effect core.",
      async: "Compose Effects instead of async functions in Effect core.",
      run: "Run Effects only at a platform boundary, not inside Effect core.",
      promise:
        "Do not construct Promises in Effect core. Use Effect.callback or boundary adapters instead.",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    if (!isEffectCoreFile(path)) return {};
    const bindings = collectEffectBindings(context.sourceCode.ast.body);
    /** @param {import('../types.ts').AstNode} node */
    const checkAsync = (node) => {
      if ("async" in node && node.async)
        context.report({ node, messageId: "async" });
    };
    return {
      ThrowStatement: (node) => context.report({ node, messageId: "throw" }),
      FunctionDeclaration: checkAsync,
      FunctionExpression: checkAsync,
      ArrowFunctionExpression: checkAsync,
      NewExpression(node) {
        if (isPromiseConstructor(node.callee)) {
          context.report({ node, messageId: "promise" });
        }
      },
      CallExpression(node) {
        if (!isEffectRunCall(node.callee, bindings)) return;
        if (isAllowedCreateAuthBoundary(path, context, node)) return;
        context.report({ node, messageId: "run" });
      },
    };
  },
};
export default rule;
