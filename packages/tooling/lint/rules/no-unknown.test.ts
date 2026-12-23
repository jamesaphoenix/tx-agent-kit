import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import rule from "./no-unknown.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester().run("no-unknown", rule, {
  valid: [
    "type Payload = { id: string };",
    "const decode = (fields: Readonly<Record<string, Schema.Json>>) => Schema.decodeUnknownSync(Input)(fields);",
    "import { Schema } from 'effect'; const input = Schema.Json;",
    // Other libraries have members of the same name.
    "import * as S from './status'; const status = S.Unknown;",
  ].map((code) => ({ code, filename: "example.ts" })),
  invalid: [
    "type Payload = Record<string, unknown>;",
    "type Result = unknown;",
    "let result: unknown;",
    "function decode(raw: unknown) { return Schema.decodeUnknownSync(Input)(raw); }",
    "const payload = value as unknown as Payload;",
    "const input = Schema.Unknown;",
    "const input = Schema.Any;",
    "import { Schema as S } from 'effect'; const input = S['Unknown'];",
    "import * as S from 'effect/Schema'; const input = S.Any;",
    "import { Unknown as Raw } from 'effect/Schema'; const input = Raw;",
    "import { Any as Wild } from 'effect/Schema'; const input = Wild;",
  ].map((code) => ({ code, filename: "example.ts", errors: 1 })),
});
