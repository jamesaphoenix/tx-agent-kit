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

/** @param {string} path */
function classifyApiSurfaceScope(path) {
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
  return { isApiSurface, apiMayImport };
}

/** @param {string} specifier */
function isInternalSchemaSpecifier(specifier) {
  return (
    /(?:^|\/)schema\.internal(?:\.[cm]?ts)?$/.test(specifier) ||
    specifier.endsWith("/schema/internal")
  );
}

/** @param {string} specifier */
function isServerPackageSpecifier(specifier) {
  return (
    NODE_BUILTINS.has(specifier) ||
    SERVER_DRIVERS_AND_RUNTIMES.has(specifier) ||
    SERVER_PREFIXES.some((prefix) => specifier.startsWith(prefix))
  );
}

/**
 * Domain root packages export Effect services (server-only); /api and /schema are allowed.
 * @param {string} specifier
 * @param {ReadonlySet<string>} domains
 */
function isServerDomainSubpath(specifier, domains) {
  const match = /^@(?:tx-agent-kit|domains)\/([^/]+)(?:\/(.*))?$/.exec(specifier);
  if (!match) return false;
  const pkg = match[1];
  const subpath = match[2];
  if (pkg && domains.has(pkg) && !subpath) return true;
  return Boolean(
    subpath && (subpath === "testing" || subpath.startsWith("testing/")),
  );
}

/**
 * @param {string} root
 * @param {string} path
 * @param {string} specifier
 * @returns {"internalSchema" | "serverModule" | undefined}
 */
function classifyRelativeSpecifier(root, path, specifier) {
  if (!specifier.startsWith(".")) return undefined;
  const destination = relative(root, resolve(root, path, "..", specifier))
    .split(sep)
    .join("/");
  const basename = destination.split("/").at(-1) ?? "";
  if (basename === "schema.internal" || basename === "schema.internal.ts") {
    return "internalSchema";
  }
  return SERVER_RELATIVE_FILES.has(basename) ? "serverModule" : undefined;
}

/**
 * @param {string} root
 * @param {string} path
 * @param {string} specifier
 * @param {ReadonlySet<string>} domains
 * @returns {"internalSchema" | "serverModule" | undefined}
 */
function classifySpecifierViolation(root, path, specifier, domains) {
  if (isInternalSchemaSpecifier(specifier)) return "internalSchema";
  if (
    isServerPackageSpecifier(specifier) ||
    isServerDomainSubpath(specifier, domains)
  ) {
    return "serverModule";
  }
  return classifyRelativeSpecifier(root, path, specifier);
}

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
    const { isApiSurface, apiMayImport } = classifyApiSurfaceScope(path);
    if (!isApiSurface && !apiMayImport) return {};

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

    if (!isApiSurface) {
      return {
        ImportDeclaration: checkDerivationImport,
        Identifier: checkDerivation,
      };
    }

    const domains = new Set(domainNames(root));
    /** @param {import('../types.ts').AstNode | null | undefined} node */
    const check = (node) => {
      const specifier = staticString(node);
      if (specifier === undefined || node == null) return;
      const messageId = classifySpecifierViolation(root, path, specifier, domains);
      if (messageId) {
        context.report({ node, messageId, data: { specifier } });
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
