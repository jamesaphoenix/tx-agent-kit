// @ts-check
import { fileContext, memberName } from "../context.mjs";

const DOMAIN_SOURCE_PATH = /^packages\/domains\/[^/]+\/src\//;

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Read the pages of a list with runListQuery and its cursors instead of raw .offset() calls in a domain service.",
    },
    messages: {
      rawOffset:
        "Do not call raw .offset() in domain services. Pass the list query from ./api to runListQuery() from @tx-agent-kit/runtime.",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    if (
      !DOMAIN_SOURCE_PATH.test(path) ||
      /\.(?:test|spec)\.[cm]?tsx?$/.test(path) ||
      path.endsWith("/testing.ts")
    ) {
      return {};
    }

    return {
      CallExpression(node) {
        if (node.callee.type !== "MemberExpression") return;
        if (memberName(node.callee) !== "offset") return;
        if (node.arguments.length === 0) return;
        context.report({ node, messageId: "rawOffset" });
      },
    };
  },
};

export default rule;
