import { resolve } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import rule from "./max-mutable-bindings.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const root = process.cwd();
const at = (path: string) => resolve(root, path);

new RuleTester({ cwd: root }).run("max-mutable-bindings", rule, {
  valid: [
    // Up to 4 let bindings allowed
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: `export function ok() { let a = 1; let b = 2; let c = 3; let d = 4; return a + b + c + d; }`,
    },
    // for (let i = 0; ...) loop counters do not count against state budget
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: `export function loops() { let sum = 0; for (let i = 0; i < 3; i++) { sum += i; } for (let j = 0; j < 3; j++) { sum += j; } for (let k = 0; k < 3; k++) { sum += k; } for (let m = 0; m < 3; m++) { sum += m; } return sum; }`,
    },
    // Nested functions have their own scope budget
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: `export function outer() { let a = 1; let b = 2; let c = 3; const inner = () => { let x = 1; let y = 2; let z = 3; return x + y + z; }; return a + b + c + inner(); }`,
    },
    // Discriminated union state machine uses 1 let binding
    {
      filename: at("packages/domains/notes/src/machine.ts"),
      code: `export function run() { let state: { kind: "idle" } | { kind: "done"; value: number } = { kind: "idle" }; state = { kind: "done", value: 1 }; return state; }`,
    },
    // Test files are exempt
    {
      filename: at("packages/domains/notes/src/service.test.ts"),
      code: `export function testHelper() { let a = 1; let b = 2; let c = 3; let d = 4; let e = 5; return a + b + c + d + e; }`,
    },
  ],
  invalid: [
    // 5 let bindings in one function scope
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: `export function flagSoup() { let loading = false; let failed = false; let retried = false; let paused = false; let done = false; return loading || failed || retried || paused || done; }`,
      errors: [{ messageId: "tooManyMutable" }],
    },
    // Multi-declarator let statement counts every declarator
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: `export function multiDecl() { let a = 1, b = 2, c = 3, d = 4, e = 5; return a + b + c + d + e; }`,
      errors: [{ messageId: "tooManyMutable" }],
    },
  ],
});
