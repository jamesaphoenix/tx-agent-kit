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

/** @param {import("../types.ts").AstNode | null | undefined} node */
function isFetchKey(node) {
  if (!node) return false;
  return (
    (node.type === "Identifier" && node.name === "fetch") ||
    staticString(node) === "fetch"
  );
}

/** @param {import("../types.ts").AstNode | null | undefined} node */
function isFunctionExpr(node) {
  return (
    node?.type === "FunctionExpression" ||
    node?.type === "ArrowFunctionExpression"
  );
}

/**
 * @param {import("../types.ts").AstNode} ancestor
 * @param {import("../types.ts").AstNode[]} ancestors
 */
function isFetchHandlerAncestor(ancestor, ancestors) {
  if (ancestor.type === "Property") {
    return (
      isFetchKey(ancestor.key) &&
      isFunctionExpr(ancestor.value) &&
      ancestors.includes(ancestor.value)
    );
  }
  if (ancestor.type === "MethodDefinition") {
    return isFetchKey(ancestor.key) && ancestors.includes(ancestor.value);
  }
  if (ancestor.type === "FunctionDeclaration") {
    return ancestor.id?.name === "fetch";
  }
  if (ancestor.type === "VariableDeclarator") {
    return (
      ancestor.id.type === "Identifier" &&
      ancestor.id.name === "fetch" &&
      isFunctionExpr(ancestor.init) &&
      ancestor.init != null &&
      ancestors.includes(ancestor.init)
    );
  }
  return false;
}

/**
 * Determine whether any ancestor of `node` is an HTTP `fetch` handler body.
 * @param {import("../types.ts").AstNode[]} ancestors
 */
function insideFetchHandler(ancestors) {
  return ancestors.some(
    (ancestor) => ancestor != null && isFetchHandlerAncestor(ancestor, ancestors),
  );
}

/** @param {import("../types.ts").AstNode} specifier */
function importedNameOf(specifier) {
  if (specifier.type !== "ImportSpecifier") return undefined;
  return specifier.imported.type === "Identifier"
    ? specifier.imported.name
    : specifier.imported.value;
}

/**
 * @param {import("../types.ts").AstNode} specifier
 * @param {{ apiBuilders: Set<string>; routers: Set<string>; directConstructors: Set<string> }} bindings
 */
function recordHttpApiSpecifier(specifier, bindings) {
  if (specifier.type !== "ImportSpecifier") return;
  const imported = importedNameOf(specifier);
  if (imported === "HttpApiBuilder") {
    bindings.apiBuilders.add(specifier.local.name);
  } else if (imported === "HttpRouter") {
    bindings.routers.add(specifier.local.name);
  } else if (imported === "toWebHandler") {
    bindings.directConstructors.add(specifier.local.name);
  }
}

/** @param {readonly import("../types.ts").AstNode[]} body */
function collectHttpApiBindings(body) {
  const bindings = {
    apiBuilders: new Set(["HttpApiBuilder"]),
    routers: new Set(["HttpRouter"]),
    directConstructors: /** @type {Set<string>} */ (new Set()),
  };
  for (const node of body) {
    if (node.type !== "ImportDeclaration") continue;
    const source = staticString(node.source);
    if (!source || !HTTP_API_MODULES.has(source)) continue;
    for (const specifier of node.specifiers) {
      recordHttpApiSpecifier(specifier, bindings);
    }
  }
  return bindings;
}

/**
 * @param {import("../types.ts").AstNode} callee
 * @param {{ apiBuilders: Set<string>; routers: Set<string>; directConstructors: Set<string> }} bindings
 */
function isRouterBuildCall(callee, bindings) {
  if (callee.type === "Identifier") {
    return bindings.directConstructors.has(callee.name);
  }
  if (
    callee.type !== "MemberExpression" ||
    callee.object.type !== "Identifier"
  ) {
    return false;
  }
  const method = memberName(callee) ?? "";
  return (
    (bindings.apiBuilders.has(callee.object.name) &&
      BUILDER_METHODS.has(method)) ||
    (bindings.routers.has(callee.object.name) && ROUTER_METHODS.has(method))
  );
}

/**
 * @param {import('../types.ts').RuleContext} context
 * @param {import('../types.ts').AstNode} node
 */
function reportIfInsideFetch(context, node) {
  const ancestors = /** @type {import("../types.ts").AstNode[]} */ (
    context.sourceCode.getAncestors(node)
  );
  if (insideFetchHandler(ancestors)) {
    context.report({ node, messageId: "perRequest" });
  }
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
    const bindings = collectHttpApiBindings(context.sourceCode.ast.body);

    return {
      CallExpression(node) {
        if (isRouterBuildCall(node.callee, bindings)) {
          reportIfInsideFetch(context, node);
        }
      },
      MemberExpression(node) {
        if (
          node.object.type === "Identifier" &&
          bindings.routers.has(node.object.name) &&
          memberName(node) === "empty"
        ) {
          reportIfInsideFetch(context, node);
        }
      },
    };
  },
};

export default rule;
