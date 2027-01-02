// @ts-check
import { fileContext, memberName, staticString } from "../context.mjs";

const DB_METHODS = new Set(["select", "insert", "update", "delete"]);
const DB_HANDLE_NAME = /^(?:db|tx|control|controlDb|tenantDb|shardDb|database)$/i;

/** @param {string} path */
function isInRawDbScope(path) {
  const inScope =
    path.startsWith("packages/application/") || path.startsWith("apps/");
  if (!inScope) return false;
  return (
    !/\.test\.[cm]?tsx?$/.test(path) &&
    !path.endsWith("/testing.ts") &&
    !path.includes("/generated/")
  );
}

/** @param {string} source */
function isDrizzleSource(source) {
  return (
    source === "drizzle-orm" ||
    source.startsWith("drizzle-orm/") ||
    source === "@tx-agent-kit/db" ||
    /^@(?:tx-agent-kit|domains)\/[^/]+\/schema(?:\.internal)?$/.test(source)
  );
}

/** @param {import('../types.ts').AstNode} specifier */
function specifierImportedName(specifier) {
  if (specifier.type !== "ImportSpecifier") return undefined;
  return specifier.imported.type === "Identifier"
    ? specifier.imported.name
    : specifier.imported.value;
}

/**
 * @param {string} source
 * @param {import('../types.ts').AstNode} specifier
 * @param {Set<string>} dbConstructors
 * @param {Set<string>} dbServices
 * @returns {boolean} true if specifier establishes Drizzle DB context
 */
function recordDbSpecifier(source, specifier, dbConstructors, dbServices) {
  if (specifier.type !== "ImportSpecifier") return false;
  const imported = specifierImportedName(specifier);
  if (
    (source === "@tx-agent-kit/runtime" && imported === "connect") ||
    (source.startsWith("drizzle-orm/") && imported === "drizzle")
  ) {
    dbConstructors.add(specifier.local.name);
    return true;
  }
  if (
    source === "@tx-agent-kit/runtime" &&
    (imported === "Database" || imported === "ControlDatabase")
  ) {
    dbServices.add(specifier.local.name);
    return true;
  }
  return false;
}

/** @param {readonly import('../types.ts').AstNode[]} body */
function collectDbImports(body) {
  /** @type {Set<string>} */
  const dbConstructors = new Set();
  /** @type {Set<string>} */
  const dbServices = new Set();
  let hasDrizzleContext = false;

  for (const node of body) {
    if (node.type !== "ImportDeclaration") continue;
    const source = staticString(node.source);
    if (!source) continue;
    if (isDrizzleSource(source)) hasDrizzleContext = true;
    for (const specifier of node.specifiers) {
      if (recordDbSpecifier(source, specifier, dbConstructors, dbServices)) {
        hasDrizzleContext = true;
      }
    }
  }
  return { dbConstructors, dbServices, hasDrizzleContext };
}

/**
 * @param {import('../types.ts').AstNode | null | undefined} expr
 * @param {{ dbConstructors: Set<string>; dbServices: Set<string> }} state
 */
function isDbConstructorCall(expr, state) {
  if (!expr) return false;
  if (
    expr.type === "CallExpression" &&
    expr.callee.type === "Identifier" &&
    state.dbConstructors.has(expr.callee.name)
  ) {
    return true;
  }
  return (
    expr.type === "YieldExpression" &&
    expr.argument?.type === "Identifier" &&
    state.dbServices.has(expr.argument.name)
  );
}

/**
 * @param {import('../types.ts').AstNode | null | undefined} receiver
 * @param {{ dbConstructors: Set<string>; dbServices: Set<string>; hasDrizzleContext: boolean; dbVars: Set<string> }} state
 */
function isDbReceiver(receiver, state) {
  if (!receiver) return false;
  if (isDbConstructorCall(receiver, state)) return true;
  if (receiver.type !== "Identifier") return false;
  return (
    state.dbVars.has(receiver.name) ||
    (state.hasDrizzleContext && DB_HANDLE_NAME.test(receiver.name))
  );
}

/** @param {import('../types.ts').AstNode | undefined} cb */
function firstCallbackParamName(cb) {
  if (
    cb?.type !== "ArrowFunctionExpression" &&
    cb?.type !== "FunctionExpression"
  ) {
    return undefined;
  }
  return cb.params[0]?.type === "Identifier" ? cb.params[0].name : undefined;
}

/**
 * Track callback param in Database.use((db) => ...) / db.transaction((tx) => ...).
 * @param {import('../types.ts').AstNode} node
 * @param {string | undefined} method
 * @param {{ dbConstructors: Set<string>; dbServices: Set<string>; hasDrizzleContext: boolean; dbVars: Set<string> }} state
 */
function trackCallbackDbParam(node, method, state) {
  if (
    node.type !== "CallExpression" ||
    node.callee.type !== "MemberExpression"
  ) {
    return;
  }
  const isUseOnService =
    method === "use" &&
    node.callee.object.type === "Identifier" &&
    state.dbServices.has(node.callee.object.name);
  const isTransactionOnDb =
    method === "transaction" && isDbReceiver(node.callee.object, state);
  if (!isUseOnService && !isTransactionOnDb) return;
  const param = firstCallbackParamName(node.arguments[0]);
  if (param) state.dbVars.add(param);
}

/**
 * @param {string} method
 * @param {string | undefined} nextMethod
 * @param {boolean} receiverIsDb
 * @param {number} argCount
 */
function isDrizzleQueryCall(method, nextMethod, receiverIsDb, argCount) {
  switch (method) {
    case "select":
      return nextMethod === "from" || receiverIsDb;
    case "insert":
      return nextMethod === "values" || receiverIsDb;
    case "update":
      return nextMethod === "set" || (receiverIsDb && argCount === 1);
    case "delete":
      return (
        nextMethod === "where" ||
        nextMethod === "returning" ||
        (receiverIsDb && argCount === 1)
      );
    default:
      return false;
  }
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Ban raw Drizzle DB queries inside packages/application and apps; route database access through owning domain services.",
    },
    messages: {
      rawDb:
        "Do not call raw Drizzle .{{method}}() outside domain services. Delegate database access to the owning domain service.",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    if (!isInRawDbScope(path)) return {};

    const imports = collectDbImports(context.sourceCode.ast.body);
    const state = { ...imports, dbVars: /** @type {Set<string>} */ (new Set()) };

    return {
      VariableDeclarator(node) {
        if (node.id.type === "Identifier" && isDbConstructorCall(node.init, state)) {
          state.dbVars.add(node.id.name);
        }
      },
      CallExpression(node) {
        if (node.callee.type !== "MemberExpression") return;
        const method = memberName(node.callee);
        trackCallbackDbParam(node, method, state);
        if (!method || !DB_METHODS.has(method)) return;

        const ancestors = /** @type {import("../types.ts").AstNode[]} */ (
          context.sourceCode.getAncestors(node)
        );
        const parent = ancestors.at(-1);
        const nextMethod =
          parent?.type === "MemberExpression" && parent.object === node
            ? memberName(parent)
            : undefined;
        const receiverIsDb = isDbReceiver(node.callee.object, state);

        if (
          isDrizzleQueryCall(method, nextMethod, receiverIsDb, node.arguments.length)
        ) {
          context.report({ node, messageId: "rawDb", data: { method } });
        }
      },
    };
  },
};

export default rule;
