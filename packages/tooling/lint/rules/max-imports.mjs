// @ts-check
import { fileContext } from "../context.mjs";
import { isGeneratedFile, isTestFile } from "./function-utils.mjs";

const MAX_IMPORTS = 25;
const BARREL_FILE_PATTERN = /(?:^|\/)index\.[cm]?[jt]sx?$/;
const SCAFFOLD_MARKER = /\/\/\s*scaffold:/;

/**
 * True when a file only re-exports symbols (barrel) or is a scaffolded wiring registry.
 * @param {string} path
 * @param {readonly import('../types.ts').AstNode[]} body
 * @param {string} sourceText
 */
function isBarrelOrRegistry(path, body, sourceText) {
  if (BARREL_FILE_PATTERN.test(path)) return true;
  if (SCAFFOLD_MARKER.test(sourceText)) return true;
  return body.every(
    (statement) =>
      statement.type === "ImportDeclaration" ||
      statement.type === "ExportAllDeclaration" ||
      (statement.type === "ExportNamedDeclaration" && statement.declaration == null),
  );
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "suggestion",
    schema: [],
    docs: {
      description:
        "Cap static import declarations per non-barrel file (<= 25) to curb fan-out and God-module sprawl.",
    },
    messages: {
      tooManyImports:
        'File "{{path}}" has {{count}} imports (maximum {{max}} for non-barrel files). Split responsibilities into focused sub-modules to keep fan-out bounded.',
    },
  },
  create(context) {
    const { path } = fileContext(context);
    if (isGeneratedFile(path) || isTestFile(path)) {
      return {};
    }

    return {
      Program(node) {
        const text = context.sourceCode.getText();
        if (isBarrelOrRegistry(path, node.body, text)) return;

        const imports = node.body.filter((stmt) => stmt.type === "ImportDeclaration");
        if (imports.length <= MAX_IMPORTS) return;

        const offending = imports[MAX_IMPORTS] ?? node;
        context.report({
          node: offending,
          messageId: "tooManyImports",
          data: {
            path,
            count: String(imports.length),
            max: String(MAX_IMPORTS),
          },
        });
      },
    };
  },
};

export default rule;
