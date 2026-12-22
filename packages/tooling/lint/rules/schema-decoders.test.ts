import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./schema-decoders.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
const root = process.cwd();
const core = resolve(root, "packages/domains/notes/src/service.ts");
const legacyFile = "scripts/legacy.ts";

new RuleTester({ cwd: root }).run("schema-decoders", rule, {
  valid: [
    { filename: core, code: "const decode = Schema.decodeSync(Schema.fromJsonString(Note));" },
    { filename: core, code: "const note = Schema.decodeUnknownSync(Note)(await response.json());" },
    { filename: core, code: "const reply = Response.json({ ok: true });" },
    { filename: resolve(root, "packages/domains/notes/src/service.test.ts"), code: "expect(response.json()).resolves.toEqual({});" },
    { filename: core, code: "export const isNote = Schema.is(Note);" },
    { filename: core, code: "const isText = (value: string | undefined): value is string => typeof value === 'string';" },
    { filename: core, code: "const isKey = (key: string): key is Key => key in handlers;" },
    { filename: core, code: "const named = (row: Row) => typeof row.name === 'string';" },
    { filename: resolve(root, "packages/domains/notes/src/service.test.ts"), code: "expect(JSON.parse(output)).toEqual({ ok: true });" },
    { filename: resolve(root, "packages/tooling/lint/check.mjs"), code: "const manifest = JSON.parse(text);" },
    { filename: resolve(root, legacyFile), code: "const config = JSON.parse(text);", options: [{ legacy: [legacyFile] }] },
  ],
  invalid: [
    { filename: core, code: "const note = JSON.parse(text);", errors: [{ messageId: "parse" }] },
    { filename: core, code: "const note: Note = JSON['parse'](text);", errors: [{ messageId: "parse" }] },
    { filename: core, code: "const note = await response.json<Note>();", errors: [{ messageId: "json" }] },
    { filename: core, code: "const load = (response: Response): Promise<Note> => response.json();", errors: [{ messageId: "promise" }] },
    { filename: core, code: "attempt(() => response.json());", errors: [{ messageId: "promise" }] },
    {
      filename: core,
      code: "const isNote = (value: Json): value is Note => typeof value.id === 'string';",
      errors: [{ messageId: "guard" }],
    },
    {
      filename: core,
      code: "function isNote(value: object): value is Note { return 'id' in value; }",
      errors: [{ messageId: "guard" }],
    },
    {
      filename: core,
      code: "function isNote(value: Json): value is Note { return typeof value.author.name === 'string'; }",
      errors: [{ messageId: "guard" }],
    },
  ],
});
