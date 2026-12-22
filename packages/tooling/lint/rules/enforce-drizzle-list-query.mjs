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
        "Enforce that paginated list queries in domain services use @tx-agent-kit/query's Drizzle layer instead of raw .offset() calls.",
    },
    messages: {
      rawOffset:
        "Do not call raw .offset() in domain services. Pass the list query from ./api to runListQuery() from @tx-agent-kit/query/drizzle.",
    },
  },
  create(context) {
    const { path } = fileContext(context);
    if (
      !DOMAIN_SOURCE_PATH.test(path) ||
      path.startsWith("packages/query/") ||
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
