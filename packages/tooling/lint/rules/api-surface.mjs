// @ts-check
import { builtinModules } from "node:module";
import { relative, resolve, sep } from "node:path";
import { domainNames, fileContext, staticString } from "../context.mjs";

const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
]);

const SERVER_DRIVERS_AND_RUNTIMES = new Set([
  "pg",
  "stripe",
  "better-auth",
  "miniflare",
  "wrangler",
  "@effect/sql-pg",
  "@effect/sql-d1",
  "@effect/platform-node",
  "drizzle-orm/node-postgres",
  "drizzle-orm/d1",
  "drizzle-orm/postgres-js",
  "drizzle-orm/better-sqlite3",
  "drizzle-orm/libsql",
  "@tx-agent-kit/db",
  "@tx-agent-kit/runtime",
  "@tx-agent-kit/local-runtime",
  "@tx-agent-kit/testing",
  "@tx-agent-kit/application",
]);

const SERVER_PREFIXES = [
  "node:",
  "cloudflare:",
  "@better-auth/",
  "@effect/platform-node/",
  "@effect/sql-pg/",
  "@effect/sql-d1/",
  "drizzle-orm/node-postgres/",
  "drizzle-orm/d1/",
];

const SERVER_RELATIVE_FILES = new Set([
  "service",
  "service.ts",
  "metering",
  "metering.ts",
  "payments",
  "payments.ts",
  "campaigns",
  "campaigns.ts",
  "testing",
  "testing.ts",
  "auth",
  "auth.ts",
]);

/**
 * True for the `createSelectSchema` in `publicRecord(createSelectSchema(table), { ... })`.
 * @param {import('../types.ts').AstNode} node
 */
const insidePublicRecord = (node) => {
  const call = node.parent;
  if (call?.type !== "CallExpression" || call.callee !== node) return false;
  const outer = call.parent;
  return (
    outer.type === "CallExpression" &&
    outer.arguments[0] === call &&
    outer.callee.type === "Identifier" &&
    outer.callee.name === "publicRecord"
  );
};

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Keep list definitions and domain and application /api surfaces browser-safe without internal schemas, services, or server runtimes, and make them say which table columns are public.",
    },
    messages: {
      internalSchema:
        "Public /api surfaces cannot import internal schema '{{specifier}}'.",
      serverModule:
        "Public /api surfaces must remain browser-safe and cannot import server module '{{specifier}}'.",
      undecidedColumns:
        "Write publicRecord(createSelectSchema(table), { public: [...], private: [...] }), so a private column cannot reach an API response by accident.",
    },
  },
  create(context) {
    const { root, path } = fileContext(context);
    const isApiSurface =
      path === "packages/application/src/api.ts" ||
      /^packages\/application\/src\/(?:features\/[^/]+|platform)\/contract\.ts$/.test(
        path,
      ) ||
      /^packages\/domains\/[^/]+\/src\/api\.ts$/.test(path) ||
      /^packages\/query\/src\/[^/]+(?<!\.test)\.ts$/.test(path);
    const domainFile = /^packages\/domains\/[^/]+\/src\/(.+)$/.exec(path)?.[1];
    const apiMayImport =
      domainFile !== undefined &&
      !SERVER_RELATIVE_FILES.has(domainFile) &&
      !domainFile.endsWith(".test.ts");
    if (!isApiSurface && !apiMayImport) return {};

    /** Local names of what this file imports from drizzle-orm/effect-schema. */
    const derivations = new Set();

    /** @param {import('../types.ts').AstNode} node */
    const undecided = (node) =>
      context.report({ node, messageId: "undecidedColumns" });

    /** @param {import('../types.ts').AstNode} node */
    const checkDerivationImport = (node) => {
      if (
        node.type !== "ImportDeclaration" ||
        staticString(node.source) !== "drizzle-orm/effect-schema"
      )
        return;
      for (const specifier of node.specifiers) {
        if (specifier.type === "ImportSpecifier")
          derivations.add(specifier.local.name);
        else undecided(specifier);
      }
    };

    /** @param {import('../types.ts').AstNode} node */
    const checkDerivation = (node) => {
      if (
        node.type === "Identifier" &&
        derivations.has(node.name) &&
        node.parent.type !== "ImportSpecifier" &&
        !insidePublicRecord(node)
      )
        undecided(node);
    };

    if (!isApiSurface)
      return {
        ImportDeclaration: checkDerivationImport,
        Identifier: checkDerivation,
      };

    const domains = new Set(domainNames(root));

    /** @param {import('../types.ts').AstNode | null | undefined} node */
    const check = (node) => {
      const specifier = staticString(node);
      if (specifier === undefined || node == null) return;

      // Internal schema check (relative or package subpath)
      if (
        /(?:^|\/)schema\.internal(?:\.[cm]?ts)?$/.test(specifier) ||
        specifier.endsWith("/schema/internal")
      ) {
        context.report({
          node,
          messageId: "internalSchema",
          data: { specifier },
        });
        return;
      }

      // Direct banned server packages, drivers, Node builtins, Cloudflare modules
      if (
        NODE_BUILTINS.has(specifier) ||
        SERVER_DRIVERS_AND_RUNTIMES.has(specifier) ||
        SERVER_PREFIXES.some((prefix) => specifier.startsWith(prefix))
      ) {
        context.report({
          node,
          messageId: "serverModule",
          data: { specifier },
        });
        return;
      }

      // Domain root packages export Effect services (server-only); /api and /schema are allowed
      const domainMatch = /^@(?:tx-agent-kit|domains)\/([^/]+)(?:\/(.*))?$/.exec(specifier);
      if (domainMatch) {
        const pkg = domainMatch[1];
        const subpath = domainMatch[2];
        if (pkg && domains.has(pkg) && !subpath) {
          context.report({
            node,
            messageId: "serverModule",
            data: { specifier },
          });
          return;
        }
        if (subpath && (subpath === "testing" || subpath.startsWith("testing/"))) {
          context.report({
            node,
            messageId: "serverModule",
            data: { specifier },
          });
          return;
        }
      }

      // Relative imports inside the domain/application pointing at service/internal modules
      if (specifier.startsWith(".")) {
        const destination = relative(root, resolve(root, path, "..", specifier))
          .split(sep)
          .join("/");
        const basename = destination.split("/").at(-1) ?? "";
        if (
          basename === "schema.internal" ||
          basename === "schema.internal.ts"
        ) {
          context.report({
            node,
            messageId: "internalSchema",
            data: { specifier },
          });
          return;
        }
        if (SERVER_RELATIVE_FILES.has(basename)) {
          context.report({
            node,
            messageId: "serverModule",
            data: { specifier },
          });
        }
      }
    };

    return {
      ImportDeclaration(node) {
        check(node.source);
        checkDerivationImport(node);
      },
      Identifier: checkDerivation,
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
      TSImportType: (node) => check(node.source),
      TSExternalModuleReference: (node) => check(node.expression),
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require")
          check(node.arguments[0]);
      },
    };
  },
};

export default rule;
