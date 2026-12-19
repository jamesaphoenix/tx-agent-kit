import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./validated-input.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
const root = process.cwd();
const boundary = resolve(root, "apps/cli/src/local.ts");
const nativeBoundary = resolve(root, "packages/runtime/src/native.ts");
const core = resolve(root, "packages/domains/notes/src/service.ts");

new RuleTester({ cwd: root }).run("validated-input", rule, {
  valid: [
    { filename: core, code: "type Payload = { id: string };" },
    {
      filename: boundary,
      code: "// unknown-input: API input is decoded immediately.\nfunction decode(raw: unknown) { return Schema.decodeUnknownSync(Input)(raw); }",
    },
    {
      filename: resolve(root, "apps/api/src/native-bridge.ts"),
      code: "async function handle(request: Request) {\n// unknown-input: API JSON is validated before use.\nlet body: unknown = await request.json(); if (!validNativeMessage(body)) return; deliver(body); }",
    },
    {
      filename: nativeBoundary,
      code: "// unknown-input: user/API event references are validated before dispatch.\nexport function validNativeMessage(value: unknown): value is { id: string } { return typeof value === 'object' && value !== null && 'id' in value; }",
    },
    {
      filename: resolve(root, "apps/api/src/handler.ts"),
      code: `import { HttpApiBuilder } from "effect/http-api";
        export const group = HttpApiBuilder.group(EdgeApi, "notes", (handlers) =>
          handlers.handle("create", ({ payload }) => service.create(payload)),
        );`,
    },
  ],
  invalid: [
    {
      filename: core,
      code: "type Payload = Record<string, unknown>;",
      errors: 1,
    },
    { filename: boundary, code: "type Result = unknown;", errors: 1 },
    {
      filename: boundary,
      code: "function decode(raw: unknown) { return raw; }",
      errors: 1,
    },
    // Comment-only bypass MUST be rejected!
    {
      filename: boundary,
      code: "// unknown-input: API input.\nfunction decode(raw: unknown) { // Schema.decodeUnknownSync(Input)(raw)\n return raw; }",
      errors: 1,
    },
    // String-literal bypass MUST be rejected!
    {
      filename: boundary,
      code: "// unknown-input: API input.\nfunction decode(raw: unknown) { const hint = 'decodeUnknownSync'; return raw; }",
      errors: 1,
    },
    // Unrelated earlier comment (not attached to declaration) MUST be rejected!
    {
      filename: boundary,
      code: "// unknown-input: earlier comment on unrelated statement.\nconst unrelated = 1;\nfunction decode(raw: unknown) { return Schema.decodeUnknownSync(Input)(raw); }",
      errors: 1,
    },
    // Decoder invoked on a different variable, NOT `raw`, MUST be rejected!
    {
      filename: boundary,
      code: "// unknown-input: API input.\nfunction decode(raw: unknown) { Schema.decodeUnknownSync(Input)(other); return raw; }",
      errors: 1,
    },
    {
      filename: core,
      code: "// unknown-input: not a registered input boundary.\nfunction decode(raw: unknown) { return Schema.decodeUnknownSync(Input)(raw); }",
      errors: 1,
    },
    {
      filename: boundary,
      code: "// unknown-input: API input is decoded immediately.\nfunction decode(raw: unknown): unknown { return Schema.decodeUnknownSync(Input)(raw); }",
      errors: 1,
    },
    {
      filename: boundary,
      code: "const payload = value as unknown as Payload;",
      errors: 1,
    },
    {
      filename: resolve(root, "apps/web/src/page.test.tsx"),
      code: "let result: unknown;",
      errors: 1,
    },
    {
      filename: resolve(
        root,
        "apps/web/src/lib/api/generated/models/result.ts",
      ),
      code: "export type Result = unknown[];",
      errors: 1,
    },
    { filename: core, code: "const input = Schema.Unknown;", errors: 1 },
    { filename: core, code: "const input = Schema.Any;", errors: 1 },
    {
      filename: core,
      code: "import { Schema as S } from 'effect'; const input = S['Unknown'];",
      errors: 1,
    },
    {
      filename: core,
      code: "import { Schema as S } from 'effect'; const input = S['Any'];",
      errors: 1,
    },
    {
      filename: core,
      code: "import { Unknown as Raw } from 'effect/Schema'; const input = Raw;",
      errors: 1,
    },
    {
      filename: core,
      code: "import { Any as Wild } from 'effect/Schema'; const input = Wild;",
      errors: 1,
    },
  ],
});
