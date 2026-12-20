// @ts-check
import { fileContext } from "../context.mjs";

const DEFAULT_MODULE_LIMIT = 800;
const COMPOSITION_OR_TEST_LIMIT = 2000;

const GENERATED_PATTERNS = [
  /\.generated\.[^/]+$/,
  /(?:^|\/)generated\//,
  /\.d\.ts$/,
];

const COMPOSITION_ROOT_PATTERNS = [
  /^apps\/[^/]+\/src\/(?:index|app|cli)\.[^/]+$/,
  /^packages\/application\/src\/api\.[^/]+$/,
];

const TEST_PATTERNS = [
  /\.(?:test|spec)\.[^/]+$/,
  /(?:^|\/)testing\//,
];

/**
 * Strip single-line and multi-line comments and count substantive code lines.
 * Returns total code lines and the 1-based line number where the limit is first exceeded.
 * @param {string} text
 * @param {number} maxLines
 */
export function measureCodeLines(text, maxLines) {
  const rawLines = text.split(/\r?\n/);
  let inBlockComment = false;
  let codeLines = 0;
  let breachLine = 1;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i] ?? "";
    let j = 0;
    let hasCode = false;
    let inString = null;

    while (j < line.length) {
      const ch = line[j];
      const next = line[j + 1];

      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false;
          j += 2;
          continue;
        }
        j += 1;
        continue;
      }

      if (inString !== null) {
        hasCode = true;
        if (ch === "\\") {
          j += 2;
          continue;
        }
        if (ch === inString) {
          inString = null;
        }
        j += 1;
        continue;
      }

      if (ch === "/" && next === "/") {
        break;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        j += 2;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") {
        inString = ch;
        hasCode = true;
        j += 1;
        continue;
      }
      if (!/\s/.test(ch)) {
        hasCode = true;
      }
      j += 1;
    }

    if (hasCode) {
      codeLines += 1;
      if (codeLines === maxLines + 1) {
        breachLine = i + 1;
      }
    }
  }

  return { codeLines, breachLine };
}

/**
 * Resolve the line budget and tier label for a repo-relative POSIX path.
 * @param {string} path
 * @param {{ maxLines?: number; tier?: string } | undefined} option
 */
function resolveLimit(path, option) {
  if (typeof option?.maxLines === "number" && option.maxLines > 0) {
    return {
      maxLines: option.maxLines,
      tier: option.tier ?? "configured",
    };
  }
  if (COMPOSITION_ROOT_PATTERNS.some((pattern) => pattern.test(path))) {
    return { maxLines: COMPOSITION_OR_TEST_LIMIT, tier: "composition root" };
  }
  if (TEST_PATTERNS.some((pattern) => pattern.test(path))) {
    return { maxLines: COMPOSITION_OR_TEST_LIMIT, tier: "test" };
  }
  return { maxLines: DEFAULT_MODULE_LIMIT, tier: "module" };
}

/** @type {import('../types.ts').Rule} */
const rule = {
  meta: {
    type: "suggestion",
    schema: [
      {
        type: "object",
        properties: {
          maxLines: { type: "number" },
          tier: { type: "string" },
        },
        additionalProperties: false,
      },
    ],
    docs: {
      description:
        "Enforce tiered maximum code-line budgets per file to prevent monolithic AI slop and enforce SOLID, DRY, KISS modularity.",
    },
    messages: {
      tooManyLines:
        'File "{{path}}" has {{lines}} code lines, exceeding the {{tier}} limit of {{max}} lines. Keep code SOLID, DRY, and KISS, and always de-duplicate shared logic instead of copy-pasting. Split cohesive responsibilities into focused modules. If there is no established folder structure for this task in this area yet, launch 2-3 subagents to propose competing modular architectures for this part of the application, then implement the most SOLID, DRY, KISS design so the codebase grows into a clean, modular state.',
    },
  },
  create(context) {
    const { path } = fileContext(context);
    if (GENERATED_PATTERNS.some((pattern) => pattern.test(path))) {
      return {};
    }

    const option =
      /** @type {{ maxLines?: number; tier?: string } | undefined} */ (
        context.options?.[0]
      );
    const { maxLines, tier } = resolveLimit(path, option);

    return {
      Program() {
        const text = context.sourceCode.getText();
        const { codeLines, breachLine } = measureCodeLines(text, maxLines);
        if (codeLines > maxLines) {
          context.report({
            loc: {
              start: { line: breachLine, column: 0 },
              end: { line: breachLine, column: 1 },
            },
            messageId: "tooManyLines",
            data: {
              path,
              lines: String(codeLines),
              max: String(maxLines),
              tier,
            },
          });
        }
      },
    };
  },
};

export default rule;
