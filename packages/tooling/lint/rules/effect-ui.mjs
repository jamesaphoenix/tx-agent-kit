// @ts-check
import { fileContext, memberName, staticString } from "../context.mjs";

const BANNED_PACKAGES = [
  "react",
  "react-dom",
  "@tanstack/react-query",
  "react-router",
  "react-router-dom",
  "ra-core",
  "msw",
  "@faker-js/faker",
];

const CLIENT_FILE_PATTERN =
  /(?:^|\/)(?:edge|auth|api)-?client\.[cm]?tsx?$/i;

const FETCH_GLOBALS = new Set(["globalThis", "window", "self"]);

/** @param {string} specifier */
function isBannedLegacyUiImport(specifier) {
  return BANNED_PACKAGES.some(
    (pkg) => specifier === pkg || specifier.startsWith(`${pkg}/`),
  );
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Enforce Effect UI discipline in apps/web/src: ban legacy React/MSW/Faker packages and raw fetch() outside client transports.",
    },
    messages: {
      legacyImport:
        "Legacy UI dependency '{{specifier}}' is disallowed in apps/web/src. Use effect/ui and Effect HttpApiClient instead.",
      rawFetch:
        "Do not call raw fetch() directly in UI modules. Route HTTP calls through EdgeClient or AuthClient.",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    if (!path.startsWith("apps/web/src/")) return {};

    const isTestFile = /\.test\.[cm]?tsx?$/.test(path);
    const isClientTransport =
      isTestFile ||
      CLIENT_FILE_PATTERN.test(path) ||
      /\/clients?\/[^/]+\.[cm]?tsx?$/.test(path);

    /** @param {import('../types.ts').AstNode | null | undefined} node */
    const checkImport = (node) => {
      const specifier = staticString(node);
      if (specifier === undefined || node == null) return;
      if (isBannedLegacyUiImport(specifier)) {
        context.report({
          node,
          messageId: "legacyImport",
          data: { specifier },
        });
      }
    };

    return {
      ImportDeclaration: (node) => checkImport(node.source),
      ExportNamedDeclaration: (node) => checkImport(node.source),
      ExportAllDeclaration: (node) => checkImport(node.source),
      ImportExpression: (node) => checkImport(node.source),
      TSImportType: (node) => checkImport(node.source),
      TSExternalModuleReference: (node) => checkImport(node.expression),
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require") {
          checkImport(node.arguments[0]);
          return;
        }
        if (isClientTransport) return;
        const callee = node.callee;
        if (
          (callee.type === "Identifier" && callee.name === "fetch") ||
          (callee.type === "MemberExpression" &&
            callee.object.type === "Identifier" &&
            FETCH_GLOBALS.has(callee.object.name) &&
            memberName(callee) === "fetch")
        ) {
          context.report({ node, messageId: "rawFetch" });
        }
      },
    };
  },
};

export default rule;
