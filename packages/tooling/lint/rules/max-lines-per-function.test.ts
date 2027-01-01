import { resolve } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import rule from "./max-lines-per-function.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const root = process.cwd();
const at = (path: string) => resolve(root, path);

const bodyLines = (count: number) =>
  Array.from({ length: count }, (_, i) => `  const v${i} = ${i};`).join("\n");

new RuleTester({ cwd: root }).run("max-lines-per-function", rule, {
  valid: [
    // Normal function under 120 substantive lines (comments and blanks ignored)
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: `export function ok() {\n${bodyLines(118)}\n  // comment\n\n  /* block\n   * comment */\n}`,
    },
    // Route file function under 60 lines
    {
      filename: at("apps/api/src/routes/custom.ts"),
      code: `export function handleCustom() {\n${bodyLines(58)}\n}`,
    },
    // Worker activity under 80 lines
    {
      filename: at("apps/worker/src/activities.ts"),
      code: `export function runActivity() {\n${bodyLines(78)}\n}`,
    },
    // Exempt Effect container wrappers: Layer.effect, Layer.scoped, Context.Service make, HttpApiBuilder.group
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: `
        export const Live = Layer.effect(Notes, Effect.gen(function* () {
          ${bodyLines(140)}
          return { ok: () => 1 };
        }));
      `,
    },
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: `
        export const Scoped = Layer.scoped(Notes, Effect.gen(function* () {
          ${bodyLines(140)}
          return { ok: () => 1 };
        }));
      `,
    },
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: `
        export class Notes extends Context.Service<Notes>()("@domains/notes/Notes", {
          make: Effect.gen(function* () {
            ${bodyLines(140)}
            return { ok: () => 1 };
          }),
        }) {}
      `,
    },
    {
      filename: at("apps/api/src/api/notes.ts"),
      code: `
        export const notesHandlers = HttpApiBuilder.group(AppApi, "notes", (handlers) =>
          handlers
            ${Array.from({ length: 70 }, (_, i) => `.handle("op${i}", () => Effect.succeed(${i}))`).join("\n")}
        );
      `,
    },
    // Test files are exempt
    {
      filename: at("packages/domains/notes/src/service.test.ts"),
      code: `export function bigTest() {\n${bodyLines(150)}\n}`,
    },
  ],
  invalid: [
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: `export function tooBig() {\n${bodyLines(120)}\n}`,
      errors: [{ messageId: "tooManyLines" }],
    },
    // Route files have stricter 60-line limit
    {
      filename: at("apps/api/src/routes/custom.ts"),
      code: `export function fatRoute() {\n${bodyLines(60)}\n}`,
      errors: [{ messageId: "tooManyLines" }],
    },
    // .handle() callbacks have stricter 60-line limit even outside routes/
    {
      filename: at("apps/api/src/api/notes.ts"),
      code: `export const h = HttpApiBuilder.group(AppApi, "notes", (handlers) => handlers.handle("fat", () => {\n${bodyLines(60)}\n}));`,
      errors: [{ messageId: "tooManyLines" }],
    },
    // Worker activities have 80-line limit
    {
      filename: at("apps/worker/src/activities.ts"),
      code: `export function fatActivity() {\n${bodyLines(80)}\n}`,
      errors: [{ messageId: "tooManyLines" }],
    },
    {
      filename: at("apps/worker/src/activities/render.ts"),
      code: `export function fatNestedActivity() {\n${bodyLines(80)}\n}`,
      errors: [{ messageId: "tooManyLines" }],
    },
    // Methods inside an exempt Layer.effect are STILL measured individually
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: `export const Live = Layer.effect(Notes, Effect.gen(function* () {\n  const fatMethod = () => {\n${bodyLines(120)}\n  };\n  return { fatMethod };\n}));`,
      errors: [{ messageId: "tooManyLines" }],
    },
  ],
});
