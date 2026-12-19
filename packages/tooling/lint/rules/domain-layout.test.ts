import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./domain-layout.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
const root = process.cwd();

new RuleTester({ cwd: root }).run("domain-layout", rule, {
  valid: [
    "packages/domains/notes/src/schema.ts",
    "packages/domains/notes/src/schema.internal.ts",
    "packages/domains/notes/src/api.ts",
    "packages/domains/notes/src/service.ts",
    "packages/domains/notes/src/testing.ts",
    "packages/domains/notes/src/index.ts",
    "packages/domains/notes/src/service.test.ts",
    "packages/domains/notes/src/service.integration.test.ts",
    "packages/domains/notes/src/metering.ts",
    "packages/domains/application/src/service.ts",
    "packages/application/src/operations/notes.ts",
  ].map((file) => ({
    filename: resolve(root, file),
    code: "export const rule = 1;",
  })),
  invalid: [
    "ports",
    "adapters",
    "repositories",
    "application",
    "use-cases",
    "infrastructure",
    "controllers",
    "dtos",
  ].map((directory) => ({
    filename: resolve(root, `packages/domains/notes/src/${directory}/index.ts`),
    code: "export const rule = 1;",
    errors: 1,
  })),
});
