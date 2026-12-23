// @ts-check
import { memberName, staticString } from "../context.mjs";

/** @typedef {import("../types.ts").AstNode} AstNode */

// Each of these gives the error it got to a function.
const HANDLERS = ["catch", "catchCause", "catchDefect", "catchEager", "mapError", "mapErrorEager"];
const HANDLER_PROPERTIES = ["catch", "onError", "onFailure"];
const LISTENERS = ["addEventListener", "on", "once"];

// These functions of Effect have no place to say what the error was.
const SILENT = ["eventually", "ignore", "ignoreCause", "option", "orElseSucceed"];

/** @param {AstNode | null} parameter */
const isUnused = (parameter) =>
  parameter?.type === "Identifier" && parameter.name.startsWith("_");

/** @param {AstNode} node */
const dropsError = (node) =>
  (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression") &&
  node.params.every(isUnused);

/**
 * The functions of a call that get an error.
 * @param {string | undefined} name
 * @param {AstNode[]} args
 */
const handlersOf = (name = "", args) => {
  if (HANDLERS.includes(name)) return args;
  const listens = LISTENERS.includes(name) && staticString(args[0]) === "error";
  return listens || name === "then" ? args.slice(1) : [];
};

/**
 * `Effect.ignore({ log: "Warn" })` writes what it ignores to the log.
 * @param {AstNode} node
 */
const isLogged = ({ parent }) =>
  parent?.type === "CallExpression" &&
  parent.arguments.some(
    (argument) =>
      argument.type === "ObjectExpression" &&
      argument.properties.some(
        (property) =>
          property.type === "Property" &&
          property.key.type === "Identifier" &&
          property.key.name === "log",
      ),
  );

/**
 * An error that nobody looks at makes a failure look like "nothing found", or like another failure.
 * @type {import("../types.ts").Rule}
 */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: { description: "Require every error to be named, passed on or logged." },
    messages: {
      swallowed:
        "This hides what went wrong. Name the error that you expect (catchTag, catchIf or a check of its code), and pass on or log every other one.",
    },
  },
  create(context) {
    /** @param {AstNode} node */
    const report = (node) => context.report({ node, messageId: "swallowed" });
    return {
      CatchClause(node) {
        if (node.param === null || isUnused(node.param)) report(node);
      },
      CallExpression(node) {
        if (handlersOf(memberName(node.callee), node.arguments).some(dropsError)) report(node);
      },
      Property(node) {
        if (
          node.key.type === "Identifier" &&
          HANDLER_PROPERTIES.includes(node.key.name) &&
          dropsError(node.value)
        )
          report(node);
      },
      MemberExpression(node) {
        if (
          node.object.type === "Identifier" &&
          node.object.name === "Effect" &&
          SILENT.includes(memberName(node) ?? "") &&
          !isLogged(node)
        )
          report(node);
      },
    };
  },
};
export default rule;
