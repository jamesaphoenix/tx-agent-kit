// @ts-check
import { relative, resolve, sep } from "node:path";
import {
  appPackageNames,
  domainNames,
  domainPackageNames,
  fileContext,
  staticString,
} from "../context.mjs";

/** Table subpaths only the database registry (packages/db) imports. */
const INTERNAL_SCHEMA_SUBPATH =
  /^@(?:tx-agent-kit|domains)\/[^/]+\/schema(?:\.internal|\/internal)$/;
const PUBLIC_API_SUBPATH = /^@(?:tx-agent-kit|domains)\/[^/]+\/api$/;
const BROWSER_SAFE_SUBPATHS = new Set(["@tx-agent-kit/runtime/errors"]);
const PUBLIC_SERVER_SUBPATHS = new Set([
  "@tx-agent-kit/runtime/process",
  "@tx-agent-kit/runtime/schema",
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
  if (path.startsWith("packages/") && !path.startsWith("packages/tooling/"))
    return 1;
  return undefined;
}

/** @param {Iterable<string>} subpaths */
const applicationSubpaths = (subpaths) =>
  [...subpaths].filter((subpath) =>
    subpath.startsWith("@tx-agent-kit/application/"),
  );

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
  if (packageName === undefined || !domainPackages.has(packageName))
    return undefined;
  if (testFile && specifier === `${packageName}/testing`) return undefined;
  return packageName;
}

/**
 * @typedef {{
 *   root: string;
 *   path: string;
 *   owner: string | undefined;
 *   browserApp: boolean;
 *   appSource: boolean;
 *   testFile: boolean;
 *   layer: number | undefined;
 *   domainPackages: ReadonlySet<string>;
 *   appPackages: ReadonlySet<string>;
 *   serverPackages: ReadonlySet<string>;
 * }} BoundaryContext
 */

/**
 * @param {string} specifier
 * @param {BoundaryContext} ctx
 */
function importedLayerOf(specifier, ctx) {
  if (specifier.startsWith(".")) {
    const target = `${relative(ctx.root, resolve(ctx.root, ctx.path, "..", specifier)).split(sep).join("/")}/`;
    return target.startsWith("packages/domains/") ? 1 : layerOf(target);
  }
  const packageName = /^@[^/]+\/[^/]+/.exec(specifier)?.[0] ?? "";
  if (ctx.appPackages.has(packageName)) return 3;
  if (packageName === "@tx-agent-kit/application") return 2;
  if (ctx.domainPackages.has(packageName)) return 1;
  return 0;
}

/**
 * @param {string} specifier
 * @param {BoundaryContext} ctx
 */
function importsUpward(specifier, ctx) {
  if (ctx.layer === undefined || ctx.layer === 3) return false;
  const imported = importedLayerOf(specifier, ctx);
  return imported !== undefined && imported > ctx.layer;
}

/** @param {string} specifier */
function isTestingSpecifier(specifier) {
  return (
    /\/testing(?:$|\/|\.ts$)/.test(specifier) ||
    specifier === "@tx-agent-kit/testing" ||
    specifier.startsWith("@tx-agent-kit/testing/") ||
    /\.(?:faker|msw)(?:\.ts)?$/.test(specifier)
  );
}

/**
 * @param {boolean} browserApp
 * @param {boolean} isPublicApiSubpath
 */
function replacementFor(browserApp, isPublicApiSubpath) {
  if (browserApp) {
    return [
      "@tx-agent-kit/application/api",
      ...applicationSubpaths(BROWSER_SAFE_SUBPATHS),
    ].join(" or ");
  }
  if (isPublicApiSubpath) return "@tx-agent-kit/application/api";
  return [
    "@tx-agent-kit/application",
    ...applicationSubpaths(PUBLIC_SERVER_SUBPATHS),
  ].join(" or ");
}

/**
 * @param {string} specifier
 * @param {BoundaryContext} ctx
 */
function classifyRelativeImport(specifier, ctx) {
  const destination = relative(ctx.root, resolve(ctx.root, ctx.path, "..", specifier))
    .split(sep)
    .join("/");
  const targetDomain = /^packages\/domains\/([^/]+)\//.exec(destination)?.[1];
  if (
    ctx.browserApp &&
    /^packages\/(?:application|runtime|local-runtime|db|domains)\//.test(
      destination,
    )
  ) {
    return "client";
  }
  if (ctx.appSource && destination.startsWith("packages/domains/")) {
    return "domain";
  }
  if (targetDomain && targetDomain !== ctx.owner) return "relative";
  if (ctx.owner && !destination.startsWith(`packages/domains/${ctx.owner}/`)) {
    return "escape";
  }
  return undefined;
}

/**
 * @param {string} specifier
 * @param {string | undefined} packageName
 * @param {BoundaryContext} ctx
 */
function isBrowserServerImport(specifier, packageName, ctx) {
  if (!ctx.browserApp) return false;
  if (PUBLIC_API_SUBPATH.test(specifier) || BROWSER_SAFE_SUBPATHS.has(specifier)) {
    return false;
  }
  return (
    specifier === "drizzle-orm" ||
    specifier.startsWith("drizzle-orm/") ||
    (packageName !== undefined && ctx.serverPackages.has(packageName))
  );
}

/**
 * @param {string} specifier
 * @param {BoundaryContext} ctx
 */
function isPrivateSubpathImport(specifier, ctx) {
  if (!/^@(?:tx-agent-kit|domains)\/[^/]+\//.test(specifier)) return false;
  if (
    PUBLIC_API_SUBPATH.test(specifier) ||
    BROWSER_SAFE_SUBPATHS.has(specifier) ||
    PUBLIC_SERVER_SUBPATHS.has(specifier) ||
    /^@(?:tx-agent-kit|domains)\/[^/]+\/schema$/.test(specifier)
  ) {
    return false;
  }
  if (
    INTERNAL_SCHEMA_SUBPATH.test(specifier) &&
    ctx.path.startsWith("packages/db/src/")
  ) {
    return false;
  }
  return !(
    /^@(?:tx-agent-kit|domains)\/[^/]+\/testing$/.test(specifier) &&
    ctx.testFile
  );
}

/**
 * @param {string} specifier
 * @param {string | undefined} packageName
 * @param {BoundaryContext} ctx
 */
function classifyPackageImport(specifier, packageName, ctx) {
  if (isBrowserServerImport(specifier, packageName, ctx)) return "client";
  if (
    ctx.path.startsWith("packages/db/src/") &&
    packageName !== undefined &&
    !specifier.endsWith("/schema") &&
    !INTERNAL_SCHEMA_SUBPATH.test(specifier)
  ) {
    return "registry";
  }
  if (
    ctx.owner &&
    specifier === "@tx-agent-kit/runtime" &&
    (ctx.path.endsWith("/schema.ts") || ctx.path.endsWith("/schema.internal.ts"))
  ) {
    return "executable";
  }
  if (
    ctx.appSource &&
    importedDomain(specifier, ctx.domainPackages, ctx.testFile) !== undefined
  ) {
    return "domain";
  }
  return isPrivateSubpathImport(specifier, ctx) ? "private" : undefined;
}

/**
 * @param {string} specifier
 * @param {BoundaryContext} ctx
 */
function classifyBoundaryViolation(specifier, ctx) {
  if (!ctx.testFile && isTestingSpecifier(specifier)) {
    return { messageId: "testing", replacement: undefined };
  }
  if (importsUpward(specifier, ctx)) {
    return { messageId: "upward", replacement: undefined };
  }
  const packageName = /^@(?:tx-agent-kit|domains)\/([^/]+)(?:\/|$)/.exec(
    specifier,
  )?.[1];
  const messageId = specifier.startsWith(".")
    ? classifyRelativeImport(specifier, ctx)
    : classifyPackageImport(specifier, packageName, ctx);
  if (!messageId) return undefined;
  return {
    messageId,
    replacement: replacementFor(ctx.browserApp, PUBLIC_API_SUBPATH.test(specifier)),
  };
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
    /** @type {BoundaryContext} */
    const ctx = {
      root,
      path,
      owner,
      browserApp: BROWSER_APP.test(path),
      appSource: APP_SOURCE.test(path),
      testFile: /\.test\.[cm]?tsx?$/.test(path) || path.endsWith("/testing.ts"),
      layer: layerOf(path),
      domainPackages: domainPackageNames(root),
      appPackages: appPackageNames(root),
      serverPackages: new Set([
        "runtime",
        "db",
        "application",
        "local-runtime",
        ...domainNames(root),
      ]),
    };

    /** @param {import('../types.ts').AstNode | null | undefined} node */
    const check = (node) => {
      const specifier = staticString(node);
      if (specifier === undefined || node == null) return;
      const violation = classifyBoundaryViolation(specifier, ctx);
      if (!violation) return;
      const data =
        violation.replacement !== undefined
          ? { specifier, replacement: violation.replacement }
          : { specifier };
      context.report({ node, messageId: violation.messageId, data });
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
