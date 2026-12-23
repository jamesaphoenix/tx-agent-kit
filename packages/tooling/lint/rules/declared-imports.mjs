// @ts-check
import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join } from "node:path";
import { fileContext, staticString, workspacePackage } from "../context.mjs";

/** @type {Map<string, ReadonlySet<string>>} */
const declaredCache = new Map();

/**
 * The packages a folder's package.json lists, and its own name.
 * @param {string} root
 * @param {string} unit
 */
function declaredPackages(root, unit) {
  const file = join(root, unit, "package.json");
  const cached = declaredCache.get(file);
  if (cached) return cached;
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  // The web app is bundled when it is built, so there a development dependency is enough.
  const development = unit === "apps/web" ? manifest.devDependencies : {};
  const declared = new Set([
    manifest.name,
    ...Object.keys({ ...manifest.dependencies, ...development }),
  ]);
  declaredCache.set(file, declared);
  return declared;
}

/**
 * The package in an import, or undefined for a relative path, the web app's `@/` or a built-in module.
 * @param {string} specifier
 */
function packageName(specifier) {
  if (/^(?:\.|\/|@\/|[a-z]+:)/.test(specifier) || isBuiltin(specifier)) return undefined;
  return specifier.split("/", specifier.startsWith("@") ? 2 : 1).join("/");
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Every package that production code imports is listed in the package.json next to it.",
    },
    messages: {
      undeclared:
        "'{{name}}' is not among the dependencies in {{unit}}/package.json. List it there: a package that is only found through the root folder is missing in production.",
    },
  },
  create(context) {
    const { root, path } = fileContext(context);
    const unit = workspacePackage(path);
    // Tests and test data use the tools that the root package.json lists.
    const isTest = /\.test\.ts$|\/testing(?:\.ts$|\/)/.test(path);
    if (!unit || !path.startsWith(`${unit}/src/`) || isTest) return {};

    /** @param {import('../types.ts').AstNode | null | undefined} node */
    const check = (node) => {
      const name = packageName(staticString(node) ?? ".");
      if (node && name && !declaredPackages(root, unit).has(name))
        context.report({ node, messageId: "undeclared", data: { name, unit } });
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
