import { resolve } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import rule from "./cognitive-complexity.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const root = process.cwd();
const at = (path: string) => resolve(root, path);

// Generates nested ifs with high cognitive complexity: 1 + 2 + 3 + 4 + 5 + 6 = 21
const deeplyNested = `
function tangled(a: boolean, b: boolean, c: boolean, d: boolean, e: boolean, f: boolean) {
  if (a) {
    if (b) {
      if (c) {
        if (d) {
          if (e) {
            if (f) {
              return 1;
            }
          }
        }
      }
    }
  }
  return 0;
}
`;

// Cognitive complexity = 1 (if) + 2 (nested if) + 3 (nested if) + 4 (nested if) + 1 (if) = 11 (> 10 route cap, <= 15 default)
const elevenComplexityBody = `
  if (a) {
    if (b) {
      if (c) {
        if (d) {
          return 1;
        }
      }
    }
  }
  if (e) return 2;
  return 0;
`;

new RuleTester({ cwd: root }).run("cognitive-complexity", rule, {
  valid: [
    // Switch on discriminated union counts only +1 regardless of case count
    {
      filename: at("packages/domains/notes/src/state.ts"),
      code: `
        function label(state: { tag: string }) {
          switch (state.tag) {
            case "a": return 1;
            case "b": return 2;
            case "c": return 3;
            case "d": return 4;
            case "e": return 5;
            case "f": return 6;
            default: return 0;
          }
        }
      `,
    },
    // Complexity 11 is allowed in a regular domain function (<= 15)
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: `export function regular(a: boolean, b: boolean, c: boolean, d: boolean, e: boolean) {${elevenComplexityBody}}`,
    },
    // Chained same logical operator counts once
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: `export const check = (a: boolean, b: boolean, c: boolean, d: boolean) => a && b && c && d;`,
    },
    // Test files are exempt
    {
      filename: at("packages/domains/notes/src/service.test.ts"),
      code: deeplyNested,
    },
  ],
  invalid: [
    // Exceeds default 15
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: deeplyNested,
      errors: [{ messageId: "tooComplex" }],
    },
    // Exceeds route handler 10 in apps/api/src/routes/**
    {
      filename: at("apps/api/src/routes/custom.ts"),
      code: `export function handleRoute(a: boolean, b: boolean, c: boolean, d: boolean, e: boolean) {${elevenComplexityBody}}`,
      errors: [{ messageId: "tooComplex" }],
    },
    // Exceeds route handler 10 in .handle(...) callback
    {
      filename: at("apps/api/src/api/notes.ts"),
      code: `export const h = HttpApiBuilder.group(AppApi, "notes", (handlers) => handlers.handle("op", (req) => { const { a, b, c, d, e } = req; ${elevenComplexityBody} }));`,
      errors: [{ messageId: "tooComplex" }],
    },
    // Exceeds route handler 10 in .handleRaw(...) Effect.gen callback
    {
      filename: at("apps/api/src/api/notes.ts"),
      code: `export const h = HttpApiBuilder.group(AppApi, "notes", (handlers) => handlers.handleRaw("raw", (req) => Effect.gen(function* () { const { a, b, c, d, e } = req; ${elevenComplexityBody} })));`,
      errors: [{ messageId: "tooComplex" }],
    },
  ],
});
