// @ts-check
import { fileContext } from "../context.mjs";
import { isGeneratedFile, isTestFile } from "./function-utils.mjs";

const SERVER_PREFIXES = [
  "apps/api/src/",
  "apps/worker/src/",
  "packages/domains/",
  "packages/application/",
];

/** @param {string} path */
function isServerSource(path) {
  if (isGeneratedFile(path) || isTestFile(path)) return false;
  if (path.endsWith("/testing.ts") || path.includes("/testing/")) return false;
  return SERVER_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/**
 * Extract readable binding names from a VariableDeclarator id pattern.
 * @param {import('../types.ts').AstNode} id
 */
function bindingLabel(id) {
  if (id.type === "Identifier") return id.name;
  return "mutable binding";
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Ban top-level mutable let/var declarations in server and domain modules to prevent cross-request state leaks.",
    },
    messages: {
      moduleMutable:
        "Do not declare mutable module-level state ('{{name}}') in server or domain code. Pass request-scoped state via Effect services/Context or function parameters to prevent cross-request leaks.",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    if (!isServerSource(path)) return {};

    /** @param {import('../types.ts').AstNode} decl */
    const checkDeclaration = (decl) => {
      if (
        decl.type !== "VariableDeclaration" ||
        (decl.kind !== "let" && decl.kind !== "var")
      ) {
        return;
      }
      for (const declarator of decl.declarations) {
        context.report({
          node: declarator,
          messageId: "moduleMutable",
          data: { name: bindingLabel(declarator.id) },
        });
      }
    };

    return {
      Program(node) {
        for (const statement of node.body) {
          if (statement.type === "VariableDeclaration") {
            checkDeclaration(statement);
          } else if (
            statement.type === "ExportNamedDeclaration" &&
            statement.declaration
          ) {
            checkDeclaration(statement.declaration);
          }
        }
      },
    };
  },
};

export default rule;
