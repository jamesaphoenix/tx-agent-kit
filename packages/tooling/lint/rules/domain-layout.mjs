// @ts-check
import { fileContext } from "../context.mjs";

const FORBIDDEN_LAYER_DIR =
  /(?:^|\/)(?:ports|adapters|repositories|application|use-cases|usecases|infrastructure|controllers|dtos)\//;

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Keep domain services streamlined without speculative internal layers.",
    },
    messages: {
      layer:
        "Keep services, schemas, api contracts and Layers flat under packages/domains/<owner>/src/; do not introduce speculative ports/adapters/repositories/application folders.",
    },
  },
  create(context) {
    const { path, owner } = fileContext(context);
    if (!owner) return {};
    const prefix = `packages/domains/${owner}/src/`;
    if (!path.startsWith(prefix)) return {};
    const insideSrc = path.slice(prefix.length);
    if (!FORBIDDEN_LAYER_DIR.test(insideSrc)) return {};
    return { Program: (node) => context.report({ node, messageId: "layer" }) };
  },
};
export default rule;
