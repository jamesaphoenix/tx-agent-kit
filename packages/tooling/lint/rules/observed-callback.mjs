// @ts-check
import { memberName, staticString } from "../context.mjs";

/** @param {import("../types.ts").AstNode} binding */
function importedNameOf(binding) {
  if (binding.type !== "ImportSpecifier") return undefined;
  return binding.imported.type === "Identifier"
    ? binding.imported.name
    : binding.imported.value;
}

/**
 * @param {string} source
 * @param {import("../types.ts").AstNode} binding
 * @param {{ observed: Set<string>; runners: Set<string>; namespaces: Set<string> }} bindings
 */
function recordObservedBinding(source, binding, bindings) {
  if (
    source === "effect/Effect" &&
    binding.type === "ImportNamespaceSpecifier"
  ) {
    bindings.namespaces.add(binding.local.name);
    return;
  }
  if (binding.type !== "ImportSpecifier") return;
  const imported = importedNameOf(binding);
  if (source === "@tx-agent-kit/runtime") {
    if (imported === "observedCallback") bindings.observed.add(binding.local.name);
    else if (imported === "run") bindings.runners.add(binding.local.name);
  } else if (source === "effect" && imported === "Effect") {
    bindings.namespaces.add(binding.local.name);
  } else if (
    source === "effect/Effect" &&
    typeof imported === "string" &&
    imported.startsWith("run")
  ) {
    bindings.runners.add(binding.local.name);
  }
}

/** @param {readonly import("../types.ts").AstNode[]} body */
function collectObservedImports(body) {
  const bindings = {
    observed: /** @type {Set<string>} */ (new Set()),
    runners: /** @type {Set<string>} */ (new Set()),
    namespaces: /** @type {Set<string>} */ (new Set()),
  };
  for (const node of body) {
    if (node.type !== "ImportDeclaration") continue;
    const source = staticString(node.source);
    if (!source) continue;
    for (const binding of node.specifiers) {
      recordObservedBinding(source, binding, bindings);
    }
  }
  return bindings;
}

/**
 * @param {import("../types.ts").AstNode} callee
 * @param {{ runners: Set<string>; namespaces: Set<string> }} bindings
 */
function isRunnerCallee(callee, bindings) {
  if (callee.type === "Identifier") return bindings.runners.has(callee.name);
  return (
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    bindings.namespaces.has(callee.object.name) &&
    Boolean(memberName(callee)?.startsWith("run"))
  );
}

/**
 * @param {import("../types.ts").AstNode[]} ancestors
 * @param {Set<string>} observed
 */
function isInsideObservedCallback(ancestors, observed) {
  return ancestors.some(
    (ancestor) =>
      ancestor.type === "CallExpression" &&
      ancestor.callee.type === "Identifier" &&
      observed.has(ancestor.callee.name) &&
      ancestor.arguments[3] !== undefined &&
      ancestors.includes(ancestor.arguments[3]),
  );
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description: "Preserve Effect context at observed platform boundaries.",
    },
    messages: {
      nested:
        "Observe Effect programs before running them. A new runtime inside an observed Promise callback loses trace context.",
    },
  },
  create(context) {
    const bindings = collectObservedImports(context.sourceCode.ast.body);
    return {
      CallExpression(node) {
        if (!isRunnerCallee(node.callee, bindings)) return;
        const ancestors = /** @type {import("../types.ts").AstNode[]} */ (
          context.sourceCode.getAncestors(node)
        );
        if (isInsideObservedCallback(ancestors, bindings.observed)) {
          context.report({ node, messageId: "nested" });
        }
      },
    };
  },
};
export default rule;
