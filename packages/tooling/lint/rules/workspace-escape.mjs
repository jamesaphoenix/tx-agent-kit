// @ts-check
import { relative, resolve, sep } from "node:path";
import { fileContext, staticString, workspacePackage } from "../context.mjs";

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Prevent deep relative imports from escaping a workspace package or scripts boundary into another workspace package.",
    },
    messages: {
      escape:
        "Relative import '{{specifier}}' crosses workspace boundary from '{{source}}' into '{{target}}'. Import through the public workspace package entry instead.",
    },
  },
  create(context) {
    const { root, path } = fileContext(context);
    const sourceUnit = workspacePackage(path);
    if (!sourceUnit) return {};

    /** @param {import('../types.ts').AstNode | null | undefined} node */
    const check = (node) => {
      const specifier = staticString(node);
      if (specifier === undefined || node == null || !specifier.startsWith("."))
        return;
      const destination = relative(root, resolve(root, path, "..", specifier))
        .split(sep)
        .join("/");
      const targetUnit = workspacePackage(destination);
      if (targetUnit && targetUnit !== sourceUnit) {
        context.report({
          node,
          messageId: "escape",
          data: {
            specifier,
            source: sourceUnit,
            target: targetUnit,
          },
        });
      }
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
