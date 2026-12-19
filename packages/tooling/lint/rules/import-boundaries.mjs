// @ts-check
import { relative, resolve, sep } from "node:path";
import { domainNames, fileContext, staticString } from "../context.mjs";

const INTERNAL_SCHEMA_SUBPATH =
  /^@tx-agent-kit\/[^/]+\/schema(?:\.internal|\/internal)$/;
const PUBLIC_API_SUBPATH = /^@tx-agent-kit\/[^/]+\/api$/;
const BROWSER_SAFE_RUNTIME_SUBPATHS = new Set([
  "@tx-agent-kit/runtime/errors",
  "@tx-agent-kit/runtime/json",
  "@tx-agent-kit/runtime/url",
]);
const PUBLIC_SERVER_SUBPATHS = new Set([
  "@tx-agent-kit/query/drizzle",
  "@tx-agent-kit/runtime/schema",
]);

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Keep package APIs public, schemas inert and browser imports client-only.",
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
        "Server dependency {{specifier}} cannot be imported by the web app.",
      registry:
        "The database registry must import table-only /schema exports, not {{specifier}}.",
    },
  },
  create(context) {
    const { root, path, owner } = fileContext(context);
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
      const packageName = /^@tx-agent-kit\/([^/]+)(?:\/|$)/.exec(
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
      if (messageId) {
        context.report({ node, messageId, data: { specifier } });
        return;
      }
      const isPublicApiSubpath = PUBLIC_API_SUBPATH.test(specifier);
      const isBrowserSafeRuntime = BROWSER_SAFE_RUNTIME_SUBPATHS.has(specifier);
      const isInternalSchemaSubpath = INTERNAL_SCHEMA_SUBPATH.test(specifier);
      const isPublicServerSubpath = PUBLIC_SERVER_SUBPATHS.has(specifier);
      const isTestingSubpath =
        specifier === "@tx-agent-kit/testing/postgres" ||
        /^@tx-agent-kit\/[^/]+\/testing$/.test(specifier);

      if (
        path.startsWith("apps/web/") &&
        !isPublicApiSubpath &&
        !isBrowserSafeRuntime &&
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
        (specifier === "@tx-agent-kit/application" ||
          (specifier === "@tx-agent-kit/runtime" &&
            (path.endsWith("/schema.ts") ||
              path.endsWith("/schema.internal.ts"))))
      )
        messageId = "executable";
      else if (
        /^@tx-agent-kit\/[^/]+\//.test(specifier) &&
        !isPublicApiSubpath &&
        !isBrowserSafeRuntime &&
        !isPublicServerSubpath &&
        !/^@tx-agent-kit\/[^/]+\/schema$/.test(specifier) &&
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
          path.startsWith("apps/web/") &&
          /^packages\/(?:application|runtime|local-runtime|db|domains)\//.test(
            destination,
          )
        )
          messageId = "client";
        else if (targetDomain && targetDomain !== owner) messageId = "relative";
        else if (owner && !destination.startsWith(`packages/domains/${owner}/`))
          messageId = "escape";
      }
      if (messageId) context.report({ node, messageId, data: { specifier } });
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
