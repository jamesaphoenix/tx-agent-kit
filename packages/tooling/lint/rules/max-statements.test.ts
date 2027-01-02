import { resolve } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import rule from "./max-statements.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const root = process.cwd();
const at = (path: string) => resolve(root, path);

const stmts = (count: number) =>
  Array.from({ length: count }, (_, i) => `const s${i} = ${i};`).join(" ");

new RuleTester({ cwd: root }).run("max-statements", rule, {
  valid: [
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: `export function ok() { ${stmts(35)} }`,
    },
    {
      filename: at("apps/api/src/routes/custom.ts"),
      code: `export function routeOk() { ${stmts(20)} }`,
    },
    // Outer Effect service container wrapper is exempt
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: `export const Live = Layer.effect(Notes, Effect.gen(function* () { ${stmts(40)} return {}; }));`,
    },
    // Test files are exempt
    {
      filename: at("packages/domains/notes/src/service.test.ts"),
      code: `export function bigTest() { ${stmts(50)} }`,
    },
  ],
  invalid: [
    // Line-packed 36 statements on one line still triggers
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: `export function packed() { ${stmts(36)} }`,
      errors: [{ messageId: "tooManyStatements" }],
    },
    // Route files cap at 20 statements
    {
      filename: at("apps/api/src/routes/custom.ts"),
      code: `export function fatRoute() { ${stmts(21)} }`,
      errors: [{ messageId: "tooManyStatements" }],
    },
    // .handle() callbacks cap at 20 statements
    {
      filename: at("apps/api/src/api/notes.ts"),
      code: `export const h = HttpApiBuilder.group(AppApi, "notes", (handlers) => handlers.handle("op", () => { ${stmts(21)} }));`,
      errors: [{ messageId: "tooManyStatements" }],
    },
  ],
});
