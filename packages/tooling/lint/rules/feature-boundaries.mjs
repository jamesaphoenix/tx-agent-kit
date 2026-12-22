// @ts-check
import { relative, resolve, sep } from "node:path";
import { fileContext, staticString } from "../context.mjs";

const APPLICATION_FEATURE = /^packages\/application\/src\/features\/([^/]+)\//;
const WEB_FEATURE = /^apps\/web\/src\/features\/([^/]+)\//;
const WEB_SHARED = /^apps\/web\/src\/(?:components|lib)\//;
const WEB_APP = /^apps\/web\/src\/app(?:\/|\.ts$|$)/;

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Keep features independent: they share work through workflows, queries and shared components, never each other's internals.",
    },
    messages: {
      application:
        "Features in packages/application cannot import each other ({{specifier}}). Put work that needs both in packages/application/src/workflows.",
      web: "A web feature may import only another feature's queries, not {{specifier}}. Move shared UI to components/shared.",
      shared:
        "Shared components and lib cannot import a feature ({{specifier}}). Pass what it needs in as arguments.",
      app: "A feature cannot import the app shell ({{specifier}}). Imports go app -> features -> components and lib.",
    },
  },
  create(context) {
    const { root, path } = fileContext(context);
    const applicationFeature = APPLICATION_FEATURE.exec(path)?.[1];
    const webFeature = WEB_FEATURE.exec(path)?.[1];
    const webShared = WEB_SHARED.test(path);
    if (!applicationFeature && !webFeature && !webShared) return {};

    /** @param {string} specifier */
    const destinationOf = (specifier) => {
      if (specifier.startsWith("@/")) return `apps/web/src/${specifier.slice(2)}`;
      if (!specifier.startsWith(".")) return undefined;
      return relative(root, resolve(root, path, "..", specifier))
        .split(sep)
        .join("/");
    };

    /** @param {string} destination */
    const problemWith = (destination) => {
      // The trailing slash lets a feature's bare folder match as well as a file inside it.
      const target = `${destination}/`;
      if (applicationFeature) {
        const other = APPLICATION_FEATURE.exec(target)?.[1];
        return other && other !== applicationFeature ? "application" : undefined;
      }
      const other = WEB_FEATURE.exec(target)?.[1];
      if (webShared) return other ? "shared" : undefined;
      if (WEB_APP.test(destination)) return "app";
      return other &&
        other !== webFeature &&
        !/^apps\/web\/src\/features\/[^/]+\/queries(?:\.ts)?$/.test(destination)
        ? "web"
        : undefined;
    };

    /** @param {import('../types.ts').AstNode | null | undefined} node */
    const check = (node) => {
      const specifier = staticString(node);
      if (specifier === undefined || node == null) return;
      const destination = destinationOf(specifier);
      const messageId = destination && problemWith(destination);
      if (messageId) context.report({ node, messageId, data: { specifier } });
    };
    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
      TSImportType: (node) => check(node.source),
    };
  },
};
export default rule;
