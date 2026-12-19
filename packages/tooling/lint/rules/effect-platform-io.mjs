// @ts-check
import { fileContext, staticString } from "../context.mjs";

const BANNED_IO_MODULES = new Set([
  "node:fs",
  "node:fs/promises",
  "fs",
  "fs/promises",
  "node:child_process",
  "child_process",
]);

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Prefer @effect/platform-node FileSystem and Command over raw node:fs and node:child_process in CLI and local-runtime.",
    },
    messages: {
      platformIo:
        "Avoid raw '{{specifier}}' in CLI and local-runtime code. Use @effect/platform-node (FileSystem, Command, Path) instead.",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    const inScope =
      path.startsWith("apps/cli/src/") ||
      path.startsWith("packages/local-runtime/src/");
    if (!inScope || /\.test\.[cm]?tsx?$/.test(path)) return {};

    /** @param {import('../types.ts').AstNode | null | undefined} node */
    const check = (node) => {
      const specifier = staticString(node);
      if (specifier === undefined || node == null) return;
      if (BANNED_IO_MODULES.has(specifier)) {
        context.report({
          node,
          messageId: "platformIo",
          data: { specifier },
        });
      }
    };

    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
      TSExternalModuleReference: (node) => check(node.expression),
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require")
          check(node.arguments[0]);
      },
    };
  },
};

export default rule;
