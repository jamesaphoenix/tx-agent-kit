import { resolve } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import rule from "./no-module-mutable-state.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const root = process.cwd();
const at = (path: string) => resolve(root, path);

new RuleTester({ cwd: root }).run("no-module-mutable-state", rule, {
  valid: [
    // Immutable module constants are allowed
    {
      filename: at("apps/api/src/routes/health.ts"),
      code: "export const MAX_RETRIES = 3; const CACHE_TTL = 60;",
    },
    // Function-local let bindings are allowed
    {
      filename: at("packages/domains/notes/src/service.ts"),
      code: "export function count() { let n = 0; n += 1; return n; }",
    },
    // Frontend files are outside server scope
    {
      filename: at("apps/web/src/lib/app-client.ts"),
      code: "let activeTenant: string | null = null; export const set = (id: string) => { activeTenant = id; };",
    },
    // Test files are exempt
    {
      filename: at("apps/api/src/routes/health.test.ts"),
      code: "let counter = 0; export const inc = () => ++counter;",
    },
  ],
  invalid: [
    {
      filename: at("apps/api/src/routes/health.ts"),
      code: "let lastSeen = 0;",
      errors: [{ messageId: "moduleMutable" }],
    },
    {
      filename: at("apps/worker/src/dispatch.ts"),
      code: "export let currentTenant = '';",
      errors: [{ messageId: "moduleMutable" }],
    },
    {
      filename: at("packages/domains/credits/src/service.ts"),
      code: "var legacyFlag = false;",
      errors: [{ messageId: "moduleMutable" }],
    },
    {
      filename: at("packages/application/src/workflows/billing-events.ts"),
      code: "let a = 1, b = 2;",
      errors: [{ messageId: "moduleMutable" }, { messageId: "moduleMutable" }],
    },
  ],
});
