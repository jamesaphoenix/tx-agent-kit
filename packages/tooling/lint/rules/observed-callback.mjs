// @ts-check
import { memberName, staticString } from "../context.mjs";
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
    const observed = new Set();
    const runners = new Set();
    const namespaces = new Set();
    for (const node of context.sourceCode.ast.body) {
      if (node.type !== "ImportDeclaration") continue;
      const source = staticString(node.source);
      for (const binding of node.specifiers) {
        if (binding.type === "ImportSpecifier") {
          const imported =
            binding.imported.type === "Identifier"
              ? binding.imported.name
              : binding.imported.value;
          if (
            source === "@tx-agent-kit/runtime" &&
            imported === "observedCallback"
          )
            observed.add(binding.local.name);
          if (source === "@tx-agent-kit/runtime" && imported === "run")
            runners.add(binding.local.name);
          if (source === "effect" && imported === "Effect")
            namespaces.add(binding.local.name);
          if (
            source === "effect/Effect" &&
            typeof imported === "string" &&
            imported.startsWith("run")
          )
            runners.add(binding.local.name);
        }
        if (
          source === "effect/Effect" &&
          binding.type === "ImportNamespaceSpecifier"
        )
          namespaces.add(binding.local.name);
      }
    }
    return {
      CallExpression(node) {
        const callee = node.callee;
        const isRun =
          callee.type === "Identifier"
            ? runners.has(callee.name)
            : callee.type === "MemberExpression" &&
              callee.object.type === "Identifier" &&
              namespaces.has(callee.object.name) &&
              memberName(callee)?.startsWith("run");
        if (!isRun) return;
        const ancestors = /** @type {import("../types.ts").AstNode[]} */ (
          context.sourceCode.getAncestors(node)
        );
        if (
          ancestors.some(
            (ancestor) =>
              ancestor.type === "CallExpression" &&
              ancestor.callee.type === "Identifier" &&
              observed.has(ancestor.callee.name) &&
              ancestor.arguments[3] !== undefined &&
              ancestors.includes(ancestor.arguments[3]),
          )
        )
          context.report({ node, messageId: "nested" });
      },
    };
  },
};
export default rule;
