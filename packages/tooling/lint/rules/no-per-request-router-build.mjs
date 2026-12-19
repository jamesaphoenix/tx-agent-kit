// @ts-check
import { fileContext, memberName, staticString } from "../context.mjs";

const HTTP_API_MODULES = new Set([
  "effect/http-api",
  "effect/http",
  "effect/unstable/httpapi",
  "effect/unstable/http",
]);

const BUILDER_METHODS = new Set(["toWebHandler", "layer", "group"]);
const ROUTER_METHODS = new Set(["toWebHandler", "add", "use", "mount"]);

/**
 * Determine whether any ancestor of `node` is an HTTP `fetch` handler body.
 * @param {import("../types.ts").AstNode[]} ancestors
 */
function insideFetchHandler(ancestors) {
  for (let i = 0; i < ancestors.length; i++) {
    const ancestor = ancestors[i];
    if (!ancestor) continue;

    // export default { async fetch(request, env, ctx) { ... } }
    if (
      ancestor.type === "Property" &&
      ((ancestor.key.type === "Identifier" && ancestor.key.name === "fetch") ||
        staticString(ancestor.key) === "fetch") &&
      (ancestor.value.type === "FunctionExpression" ||
        ancestor.value.type === "ArrowFunctionExpression") &&
      ancestors.includes(ancestor.value)
    ) {
      return true;
    }

    // class Worker extends WorkerEntrypoint { async fetch(request) { ... } }
    if (
      ancestor.type === "MethodDefinition" &&
      ((ancestor.key.type === "Identifier" && ancestor.key.name === "fetch") ||
        staticString(ancestor.key) === "fetch") &&
      ancestors.includes(ancestor.value)
    ) {
      return true;
    }

    // function fetch(request: Request) { ... }
    if (
      ancestor.type === "FunctionDeclaration" &&
      ancestor.id?.name === "fetch"
    ) {
      return true;
    }

    // const fetch = async (request: Request) => { ... }
    if (
      ancestor.type === "VariableDeclarator" &&
      ancestor.id.type === "Identifier" &&
      ancestor.id.name === "fetch" &&
      ancestor.init &&
      (ancestor.init.type === "ArrowFunctionExpression" ||
        ancestor.init.type === "FunctionExpression") &&
      ancestors.includes(ancestor.init)
    ) {
      return true;
    }
  }
  return false;
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Assemble Effect HTTP routers and web handlers at module scope rather than inside per-request fetch handlers.",
    },
    messages: {
      perRequest:
        "Do not construct HttpApi/HttpRouter handlers inside a per-request fetch() handler. Build the router once at module scope.",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    if (/\.test\.[cm]?tsx?$/.test(path)) return {};

    const apiBuilders = new Set(["HttpApiBuilder"]);
    const routers = new Set(["HttpRouter"]);
    /** @type {Set<string>} */
    const directConstructors = new Set();

    for (const node of context.sourceCode.ast.body) {
      if (node.type !== "ImportDeclaration") continue;
      const source = staticString(node.source);
      if (!source || !HTTP_API_MODULES.has(source)) continue;
      for (const specifier of node.specifiers) {
        if (specifier.type === "ImportSpecifier") {
          const imported =
            specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : specifier.imported.value;
          if (imported === "HttpApiBuilder")
            apiBuilders.add(specifier.local.name);
          if (imported === "HttpRouter") routers.add(specifier.local.name);
          if (imported === "toWebHandler")
            directConstructors.add(specifier.local.name);
        }
      }
    }

    return {
      CallExpression(node) {
        const callee = node.callee;
        const isBuildCall =
          (callee.type === "Identifier" &&
            directConstructors.has(callee.name)) ||
          (callee.type === "MemberExpression" &&
            callee.object.type === "Identifier" &&
            ((apiBuilders.has(callee.object.name) &&
              BUILDER_METHODS.has(memberName(callee) ?? "")) ||
              (routers.has(callee.object.name) &&
                ROUTER_METHODS.has(memberName(callee) ?? ""))));
        if (!isBuildCall) return;
        const ancestors = /** @type {import("../types.ts").AstNode[]} */ (
          context.sourceCode.getAncestors(node)
        );
        if (insideFetchHandler(ancestors)) {
          context.report({ node, messageId: "perRequest" });
        }
      },
      MemberExpression(node) {
        if (
          node.object.type === "Identifier" &&
          routers.has(node.object.name) &&
          memberName(node) === "empty"
        ) {
          const ancestors = /** @type {import("../types.ts").AstNode[]} */ (
            context.sourceCode.getAncestors(node)
          );
          if (insideFetchHandler(ancestors)) {
            context.report({ node, messageId: "perRequest" });
          }
        }
      },
    };
  },
};

export default rule;
