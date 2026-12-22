// @ts-check
import { fileContext, memberName, staticString } from "../context.mjs";

const DB_METHODS = new Set(["select", "insert", "update", "delete"]);
const DB_HANDLE_NAME = /^(?:db|tx|control|controlDb|tenantDb|shardDb|database)$/i;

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
    const inScope =
      path.startsWith("packages/application/") || path.startsWith("apps/");
    if (
      !inScope ||
      /\.test\.[cm]?tsx?$/.test(path) ||
      path.endsWith("/testing.ts") ||
      path.includes("/generated/")
    ) {
      return {};
    }

    /** @type {Set<string>} */
    const dbConstructors = new Set();
    /** @type {Set<string>} */
    const dbServices = new Set();
    let hasDrizzleContext = false;

    for (const node of context.sourceCode.ast.body) {
      if (node.type !== "ImportDeclaration") continue;
      const source = staticString(node.source);
      if (!source) continue;
      if (
        source === "drizzle-orm" ||
        source.startsWith("drizzle-orm/") ||
        source === "@tx-agent-kit/db" ||
        /^@(?:tx-agent-kit|domains)\/[^/]+\/schema(?:\.internal)?$/.test(source)
      ) {
        hasDrizzleContext = true;
      }
      for (const specifier of node.specifiers) {
        if (specifier.type !== "ImportSpecifier") continue;
        const imported =
          specifier.imported.type === "Identifier"
            ? specifier.imported.name
            : specifier.imported.value;
        if (source === "@tx-agent-kit/runtime" && imported === "connect") {
          dbConstructors.add(specifier.local.name);
          hasDrizzleContext = true;
        }
        if (
          source === "@tx-agent-kit/runtime" &&
          (imported === "Database" || imported === "ControlDatabase")
        ) {
          dbServices.add(specifier.local.name);
          hasDrizzleContext = true;
        }
        if (source.startsWith("drizzle-orm/") && imported === "drizzle") {
          dbConstructors.add(specifier.local.name);
          hasDrizzleContext = true;
        }
      }
    }

    /** @type {Set<string>} */
    const dbVars = new Set();

    /** @param {import('../types.ts').AstNode | null | undefined} expr */
    const isDbConstructorCall = (expr) => {
      if (!expr) return false;
      if (
        expr.type === "CallExpression" &&
        expr.callee.type === "Identifier" &&
        dbConstructors.has(expr.callee.name)
      ) {
        return true;
      }
      if (
        expr.type === "YieldExpression" &&
        expr.argument?.type === "Identifier" &&
        dbServices.has(expr.argument.name)
      ) {
        return true;
      }
      return false;
    };

    /** @param {import('../types.ts').AstNode | null | undefined} receiver */
    const isDbReceiver = (receiver) => {
      if (!receiver) return false;
      if (isDbConstructorCall(receiver)) return true;
      if (receiver.type === "Identifier") {
        if (dbVars.has(receiver.name)) return true;
        if (hasDrizzleContext && DB_HANDLE_NAME.test(receiver.name)) return true;
      }
      return false;
    };

    return {
      VariableDeclarator(node) {
        if (node.id.type === "Identifier" && isDbConstructorCall(node.init)) {
          dbVars.add(node.id.name);
        }
      },
      CallExpression(node) {
        // Track callback param in Database.use((db) => ...) / db.transaction((tx) => ...)
        if (node.callee.type === "MemberExpression") {
          const calleeMethod = memberName(node.callee);
          if (
            calleeMethod === "use" &&
            node.callee.object.type === "Identifier" &&
            dbServices.has(node.callee.object.name)
          ) {
            const cb = node.arguments[0];
            if (
              (cb?.type === "ArrowFunctionExpression" ||
                cb?.type === "FunctionExpression") &&
              cb.params[0]?.type === "Identifier"
            ) {
              dbVars.add(cb.params[0].name);
            }
          }
          if (calleeMethod === "transaction" && isDbReceiver(node.callee.object)) {
            const cb = node.arguments[0];
            if (
              (cb?.type === "ArrowFunctionExpression" ||
                cb?.type === "FunctionExpression") &&
              cb.params[0]?.type === "Identifier"
            ) {
              dbVars.add(cb.params[0].name);
            }
          }
        }

        if (node.callee.type !== "MemberExpression") return;
        const method = memberName(node.callee);
        if (!method || !DB_METHODS.has(method)) return;

        const ancestors = /** @type {import("../types.ts").AstNode[]} */ (
          context.sourceCode.getAncestors(node)
        );
        const parent = ancestors.at(-1);
        const nextMethod =
          parent?.type === "MemberExpression" && parent.object === node
            ? memberName(parent)
            : undefined;
        const receiverIsDb = isDbReceiver(node.callee.object);

        const isDrizzleQuery =
          (method === "select" && (nextMethod === "from" || receiverIsDb)) ||
          (method === "insert" && (nextMethod === "values" || receiverIsDb)) ||
          (method === "update" &&
            (nextMethod === "set" ||
              (receiverIsDb && node.arguments.length === 1))) ||
          (method === "delete" &&
            (nextMethod === "where" ||
              nextMethod === "returning" ||
              (receiverIsDb && node.arguments.length === 1)));

        if (isDrizzleQuery) {
          context.report({
            node,
            messageId: "rawDb",
            data: { method },
          });
        }
      },
    };
  },
};

export default rule;
