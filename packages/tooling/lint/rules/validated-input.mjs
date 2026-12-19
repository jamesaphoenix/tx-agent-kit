// @ts-check
import { fileContext, memberName, staticString } from "../context.mjs";

// Reviewed transport decoders, not file-wide exemptions.
const BOUNDARIES = new Set([
  "packages/application/src/operation.ts",
  "packages/application/src/application.ts",
  "packages/runtime/src/native.ts",
  "apps/api/src/native-bridge.ts",
  "apps/cli/src/local.ts",
]);

const BANNED_SCHEMA_PROPS = new Set(["Unknown", "Any"]);

const VALIDATOR_NAMES = new Set([
  "decodeUnknown",
  "decodeUnknownSync",
  "decodeUnknownEffect",
  "decodeUnknownOption",
  "decodeUnknownEither",
  "decodeUnknownExit",
  "decodeUnknownPromise",
  "validNativeMessage",
]);

const COMMENT_ANCHOR_TYPES = new Set([
  "Identifier",
  "VariableDeclarator",
  "VariableDeclaration",
  "Property",
  "MethodDefinition",
  "FunctionDeclaration",
  "ExportNamedDeclaration",
]);

const FUNCTION_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

/**
 * Walk an AST subtree generically using runtime object keys, skipping parent links.
 * @param {import("../types.ts").AstNode | null | undefined} root
 * @param {(node: import("../types.ts").AstNode) => boolean | void} visit
 */
function walkAst(root, visit) {
  if (!root || typeof root !== "object") return;
  /** @type {import("../types.ts").AstNode[]} */
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || typeof current !== "object" || typeof current.type !== "string")
      continue;
    if (visit(current) === true) return;
    for (const [key, value] of Object.entries(current)) {
      if (key === "parent" || key === "range" || key === "loc" || !value)
        continue;
      if (Array.isArray(value)) {
        for (let i = value.length - 1; i >= 0; i--) {
          const item = value[i];
          if (item && typeof item === "object" && "type" in item) {
            stack.push(/** @type {import("../types.ts").AstNode} */ (item));
          }
        }
      } else if (typeof value === "object" && "type" in value) {
        stack.push(/** @type {import("../types.ts").AstNode} */ (value));
      }
    }
  }
}

/**
 * Check whether an AST node references the given identifier name.
 * @param {import("../types.ts").AstNode | null | undefined} node
 * @param {string} targetName
 */
function referencesIdentifier(node, targetName) {
  let found = false;
  walkAst(node, (current) => {
    if (current.type === "Identifier" && current.name === targetName) {
      found = true;
      return true;
    }
  });
  return found;
}

/**
 * Check whether an expression is a direct/member reference to a recognized validator.
 * @param {import("../types.ts").AstNode} expr
 * @param {ReadonlySet<string>} validatorBindings
 */
function isValidatorCallee(expr, validatorBindings) {
  if (expr.type === "Identifier") {
    return VALIDATOR_NAMES.has(expr.name) || validatorBindings.has(expr.name);
  }
  if (expr.type === "MemberExpression") {
    const name = memberName(expr);
    return name !== undefined && VALIDATOR_NAMES.has(name);
  }
  return false;
}

/**
 * Determine whether a CallExpression invokes a recognized decoder/validator on `targetName`.
 * Supports direct calls (`validNativeMessage(body)`), bound decoders (`decodeNativeMessageOption(value)`),
 * member calls (`Schema.decodeUnknownSync(S)(raw)`), and curried calls (`decodeUnknownEffect(schema)(raw)`).
 * @param {import("../types.ts").AstNode} call
 * @param {string} targetName
 * @param {ReadonlySet<string>} validatorBindings
 */
function isValidatorCallOn(call, targetName, validatorBindings) {
  if (call.type !== "CallExpression") return false;
  const callee = call.callee;

  // Direct call: validNativeMessage(body) or decodeNativeMessageOption(value) or Schema.decodeUnknownSync(schema, raw)
  if (
    isValidatorCallee(callee, validatorBindings) &&
    call.arguments.some((arg) => referencesIdentifier(arg, targetName))
  ) {
    return true;
  }

  // Curried call: Schema.decodeUnknownEffect(input)(raw)
  if (
    callee.type === "CallExpression" &&
    isValidatorCallee(callee.callee, validatorBindings) &&
    call.arguments.some((arg) => referencesIdentifier(arg, targetName))
  ) {
    return true;
  }

  return false;
}

/**
 * Check via AST whether `fn` validates or narrows `targetName` (never fooled by comments or strings).
 * @param {import("../types.ts").AstNode} fn
 * @param {string} targetName
 * @param {ReadonlySet<string>} validatorBindings
 */
function functionValidatesTarget(fn, targetName, validatorBindings) {
  // 1. Enclosing function body invokes a real decoder/validator AST call on `targetName`.
  if ("body" in fn && fn.body) {
    let validated = false;
    walkAst(
      /** @type {import("../types.ts").AstNode} */ (fn.body),
      (current) => {
        if (isValidatorCallOn(current, targetName, validatorBindings)) {
          validated = true;
          return true;
        }
      },
    );
    if (validated) return true;
  }

  // 2. Type-predicate guard function with manual runtime checks:
  // `function validNativeMessage(value: unknown): value is NativeMessage`
  if ("returnType" in fn && fn.returnType && typeof fn.returnType === "object") {
    let narrowsTarget = false;
    walkAst(
      /** @type {import("../types.ts").AstNode} */ (fn.returnType),
      (current) => {
        if (
          current.type === "TSTypePredicate" &&
          current.parameterName?.type === "Identifier" &&
          current.parameterName.name === targetName
        ) {
          narrowsTarget = true;
          return true;
        }
      },
    );
    if (narrowsTarget && "body" in fn && fn.body) {
      let hasRuntimeCheck = false;
      walkAst(
        /** @type {import("../types.ts").AstNode} */ (fn.body),
        (current) => {
          if (
            (current.type === "UnaryExpression" &&
              current.operator === "typeof" &&
              referencesIdentifier(current.argument, targetName)) ||
            (current.type === "BinaryExpression" &&
              (current.operator === "in" || current.operator === "instanceof") &&
              referencesIdentifier(current.right, targetName))
          ) {
            hasRuntimeCheck = true;
            return true;
          }
        },
      );
      if (hasRuntimeCheck) return true;
    }
  }

  return false;
}

/**
 * Check immediate leading AST comments (not an arbitrary text slice) for `unknown-input: <reason>`.
 * @param {import("../types.ts").RuleContext} context
 * @param {import("../types.ts").AstNode[]} ancestors
 */
function hasLeadingUnknownInputComment(context, ancestors) {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const ancestor = ancestors[i];
    if (!ancestor) continue;
    if (
      ancestor.type === "BlockStatement" ||
      ancestor.type === "Program"
    ) {
      break;
    }
    if (COMMENT_ANCHOR_TYPES.has(ancestor.type)) {
      const comments = context.sourceCode.getCommentsBefore(ancestor);
      if (
        comments.some((comment) =>
          /^\s*unknown-input:\s+\S/.test(comment.value),
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

/** @type {import('../types.ts').Rule} */
export default {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Restrict unknown to reviewed, immediately validated input boundaries and ban Schema.Unknown and Schema.Any.",
    },
    messages: {
      unknown:
        "Use a concrete type. unknown is only permitted on reviewed, immediately validated user/API input declarations.",
      schema:
        "Schema.Unknown and Schema.Any permit unvalidated internal data. Define a concrete schema.",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    const schemaNames = new Set(["Schema"]);
    /** @type {Set<string>} */
    const validatorBindings = new Set();
    for (const node of context.sourceCode.ast.body) {
      if (node.type === "VariableDeclaration") {
        for (const decl of node.declarations) {
          if (
            decl.id.type === "Identifier" &&
            decl.init?.type === "CallExpression" &&
            isValidatorCallee(decl.init.callee, validatorBindings)
          ) {
            validatorBindings.add(decl.id.name);
          }
        }
        continue;
      }
      if (
        node.type === "ExportNamedDeclaration" &&
        node.declaration?.type === "VariableDeclaration"
      ) {
        for (const decl of node.declaration.declarations) {
          if (
            decl.id.type === "Identifier" &&
            decl.init?.type === "CallExpression" &&
            isValidatorCallee(decl.init.callee, validatorBindings)
          ) {
            validatorBindings.add(decl.id.name);
          }
        }
        continue;
      }
      if (node.type !== "ImportDeclaration") continue;
      const source = staticString(node.source);
      for (const specifier of node.specifiers) {
        if (
          source === "effect" &&
          specifier.type === "ImportSpecifier" &&
          specifier.imported.type === "Identifier" &&
          specifier.imported.name === "Schema"
        )
          schemaNames.add(specifier.local.name);
        if (
          source === "effect/Schema" &&
          specifier.type === "ImportNamespaceSpecifier"
        )
          schemaNames.add(specifier.local.name);
        if (
          source === "effect/Schema" &&
          specifier.type === "ImportSpecifier" &&
          specifier.imported.type === "Identifier" &&
          BANNED_SCHEMA_PROPS.has(specifier.imported.name)
        )
          context.report({ node: specifier, messageId: "schema" });
      }
    }
    return {
      TSUnknownKeyword(node) {
        const ancestors = /** @type {import("../types.ts").AstNode[]} */ (
          context.sourceCode.getAncestors(node)
        );
        const annotation = ancestors.at(-1);
        const identifier = ancestors.at(-2);
        const container = ancestors.at(-3);
        const fn = ancestors
          .slice()
          .reverse()
          .find((parent) => FUNCTION_TYPES.has(parent.type));

        const declaration =
          annotation?.type === "TSTypeAnnotation" &&
          identifier?.type === "Identifier" &&
          ["raw", "body", "value"].includes(identifier.name) &&
          (container?.type === "VariableDeclarator" ||
            (fn !== undefined &&
              "params" in fn &&
              fn.params.some((param) => param === identifier)));

        if (
          BOUNDARIES.has(path) &&
          declaration &&
          fn &&
          identifier?.type === "Identifier" &&
          hasLeadingUnknownInputComment(context, ancestors) &&
          functionValidatesTarget(fn, identifier.name, validatorBindings)
        ) {
          return;
        }
        context.report({ node, messageId: "unknown" });
      },
      MemberExpression(node) {
        if (
          node.object.type === "Identifier" &&
          schemaNames.has(node.object.name) &&
          BANNED_SCHEMA_PROPS.has(memberName(node) ?? "")
        )
          context.report({ node, messageId: "schema" });
      },
    };
  },
};
