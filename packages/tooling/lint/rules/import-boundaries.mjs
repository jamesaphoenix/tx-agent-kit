// @ts-check
import { relative, resolve, sep } from "node:path";
import { appPackageNames, domainNames, domainPackageNames, fileContext, staticString } from "../context.mjs";

/** Table subpaths only the database registry (packages/db) imports. */
const INTERNAL_SCHEMA_SUBPATH =
  /^@(?:tx-agent-kit|domains)\/[^/]+\/schema(?:\.internal|\/internal)$/;
const PUBLIC_API_SUBPATH = /^@(?:tx-agent-kit|domains)\/[^/]+\/api$/;
const BROWSER_SAFE_SUBPATHS = new Set([
  "@tx-agent-kit/runtime/errors",
  "@tx-agent-kit/runtime/json",
  "@tx-agent-kit/runtime/url",
]);
const PUBLIC_SERVER_SUBPATHS = new Set([
  "@tx-agent-kit/query/drizzle",
  "@tx-agent-kit/runtime/process",
  "@tx-agent-kit/runtime/schema",
  // Barrel-free local-runtime modules. Scripts that vitest.integration.config.ts loads run under
  // Node's own ESM loader, which cannot resolve the runtime barrel's extensionless imports.
  "@tx-agent-kit/local-runtime/errors",
  "@tx-agent-kit/local-runtime/state",
]);
/** Apps whose bundles run in the browser. */
const BROWSER_APP = /^apps\/web\//;
/** App source: a thin adapter that reaches domains only through @tx-agent-kit/application. */
const APP_SOURCE = /^apps\/[^/]+\/src\//;

/**
 * Imports only point down: packages/domains -> packages/application -> apps. Tooling is exempt,
 * it inspects every layer.
 * @param {string} path
 */
function layerOf(path) {
  if (path.startsWith("apps/")) return 3;
  if (path.startsWith("packages/application/")) return 2;
  if (/^packages\/(?:config|query|runtime)\//.test(path)) return 0;
  if (path.startsWith("packages/") && !path.startsWith("packages/tooling/")) return 1;
  return undefined;
}

/** @param {Iterable<string>} subpaths */
const applicationSubpaths = (subpaths) =>
  [...subpaths].filter((subpath) => subpath.startsWith("@tx-agent-kit/application/"));

/**
 * The domain package a bare specifier imports, or undefined for anything else. A test may still
 * import a domain's /testing row builders, which the `testing` check already keeps out of
 * production code.
 * @param {string} specifier
 * @param {ReadonlySet<string>} domainPackages
 * @param {boolean} testFile
 */
function importedDomain(specifier, domainPackages, testFile) {
  const packageName = /^(@[^/]+\/[^/]+|[^@./][^/]*)/.exec(specifier)?.[1];
  if (packageName === undefined || !domainPackages.has(packageName)) return undefined;
  if (testFile && specifier === `${packageName}/testing`) return undefined;
  return packageName;
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Keep package APIs public, schemas inert, browser imports client-only and apps off domain packages.",
    },
    messages: {
      testing:
        "Test factories and mocks cannot be imported by production code: {{specifier}}.",
      executable: "Domain definitions cannot depend on {{specifier}}.",
      private:
        "Use the public package entry, /api, or /schema, not {{specifier}}.",
      relative:
        "Import another domain through its public package API, not {{specifier}}.",
      escape: "Domain relative import escapes its package: {{specifier}}.",
      client:
        "Server dependency {{specifier}} cannot be imported by a browser app.",
      domain:
        "Apps reach domains only through @tx-agent-kit/application. Import what {{specifier}} provides from {{replacement}}, adding a re-export or use case there if it is missing.",
      upward:
        "Imports flow packages/domains -> packages/application -> apps, so {{specifier}} cannot be imported here. Move what both sides need down a layer.",
      registry:
        "The database registry must import table-only /schema exports, not {{specifier}}.",
    },
  },
  create(context) {
    const { root, path, owner } = fileContext(context);
    const browserApp = BROWSER_APP.test(path);
    const appSource = APP_SOURCE.test(path);
    const domainPackages = domainPackageNames(root);
    const layer = layerOf(path);
    const appPackages = appPackageNames(root);
    /** @param {string} specifier */
    const importsUpward = (specifier) => {
      if (layer === undefined || layer === 3) return false;
      const target = specifier.startsWith(".")
        ? relative(root, resolve(root, path, "..", specifier)).split(sep).join("/") + "/"
        : undefined;
      const packageName = /^@[^/]+\/[^/]+/.exec(specifier)?.[0] ?? "";
      const imported =
        target !== undefined
          ? target.startsWith("packages/domains/") ? 1 : layerOf(target)
          : appPackages.has(packageName)
            ? 3
            : packageName === "@tx-agent-kit/application"
              ? 2
              : domainPackages.has(packageName)
                ? 1
                : 0;
      return imported !== undefined && imported > layer;
    };
    const serverPackages = new Set([
      "runtime",
      "db",
      "application",
      "local-runtime",
      ...domainNames(root),
    ]);
    /** @param {import('../types.ts').AstNode | null | undefined} node */
    const check = (node) => {
      const specifier = staticString(node);
      if (specifier === undefined || node == null) return;
      const packageName = /^@(?:tx-agent-kit|domains)\/([^/]+)(?:\/|$)/.exec(
        specifier,
      )?.[1];
      let messageId;
      const testFile =
        /\.test\.[cm]?tsx?$/.test(path) ||
        path.endsWith("/testing.ts") ||
        path === "scripts/test-setup.ts" ||
        path.startsWith("vitest.");
      if (
        !testFile &&
        (/\/testing(?:$|\/|\.ts$)/.test(specifier) ||
          specifier === "@tx-agent-kit/testing" ||
          specifier.startsWith("@tx-agent-kit/testing/") ||
          /\.(?:faker|msw)(?:\.ts)?$/.test(specifier))
      )
        messageId = "testing";
      if (messageId === undefined && importsUpward(specifier)) messageId = "upward";
      if (messageId) {
        context.report({ node, messageId, data: { specifier } });
        return;
      }
      const isPublicApiSubpath = PUBLIC_API_SUBPATH.test(specifier);
      const isBrowserSafe = BROWSER_SAFE_SUBPATHS.has(specifier);
      const isInternalSchemaSubpath = INTERNAL_SCHEMA_SUBPATH.test(specifier);
      const isPublicServerSubpath = PUBLIC_SERVER_SUBPATHS.has(specifier);
      const isTestingSubpath =
        specifier === "@tx-agent-kit/testing/postgres" ||
        /^@(?:tx-agent-kit|domains)\/[^/]+\/testing$/.test(specifier);

      const domain = appSource
        ? importedDomain(specifier, domainPackages, testFile)
        : undefined;
      const replacement = browserApp
        ? ["@tx-agent-kit/application/api", ...applicationSubpaths(BROWSER_SAFE_SUBPATHS)].join(" or ")
        : isPublicApiSubpath
          ? "@tx-agent-kit/application/api"
          : ["@tx-agent-kit/application", ...applicationSubpaths(PUBLIC_SERVER_SUBPATHS)].join(" or ");

      if (
        browserApp &&
        !isPublicApiSubpath &&
        !isBrowserSafe &&
        (specifier === "drizzle-orm" ||
          specifier.startsWith("drizzle-orm/") ||
          specifier === "@tx-agent-kit/query/drizzle" ||
          (packageName && serverPackages.has(packageName)))
      )
        messageId = "client";
      else if (
        path.startsWith("packages/db/src/") &&
        packageName &&
        !specifier.endsWith("/schema") &&
        !isInternalSchemaSubpath
      )
        messageId = "registry";
      else if (
        owner &&
        specifier === "@tx-agent-kit/runtime" &&
        (path.endsWith("/schema.ts") || path.endsWith("/schema.internal.ts"))
      )
        messageId = "executable";
      else if (domain !== undefined) messageId = "domain";
      else if (
        /^@(?:tx-agent-kit|domains)\/[^/]+\//.test(specifier) &&
        !isPublicApiSubpath &&
        !isBrowserSafe &&
        !isPublicServerSubpath &&
        !/^@(?:tx-agent-kit|domains)\/[^/]+\/schema$/.test(specifier) &&
        !(isInternalSchemaSubpath && path.startsWith("packages/db/src/")) &&
        !(isTestingSubpath && testFile)
      )
        messageId = "private";
      else if (specifier.startsWith(".")) {
        const destination = relative(root, resolve(root, path, "..", specifier))
          .split(sep)
          .join("/");
        const targetDomain = /^packages\/domains\/([^/]+)\//.exec(
          destination,
        )?.[1];
        if (
          browserApp &&
          /^packages\/(?:application|runtime|local-runtime|db|domains)\//.test(
            destination,
          )
        )
          messageId = "client";
        else if (appSource && destination.startsWith("packages/domains/"))
          messageId = "domain";
        else if (targetDomain && targetDomain !== owner) messageId = "relative";
        else if (owner && !destination.startsWith(`packages/domains/${owner}/`))
          messageId = "escape";
      }
      if (messageId)
        context.report({ node, messageId, data: { specifier, replacement } });
    };
    return {
      ImportDeclaration: (node) => check(node.source),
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
