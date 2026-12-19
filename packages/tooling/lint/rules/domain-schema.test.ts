import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./domain-schema.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
const root = process.cwd();
const schema = resolve(root, "packages/domains/notes/src/schema.ts");
const internalSchema = resolve(
  root,
  "packages/domains/notes/src/schema.internal.ts",
);

new RuleTester({ cwd: root }).run("domain-schema", rule, {
  valid: [
    {
      filename: schema,
      code: "import { sqliteTable as table } from 'drizzle-orm/sqlite-core'; export const notes = table(\n 'notes', {});",
    },
    {
      filename: internalSchema,
      code: "import { pgTable } from 'drizzle-orm/pg-core'; export const noteTokens = pgTable('note_tokens', {});",
    },
    {
      filename: schema,
      code: "import * as sqlite from 'drizzle-orm/sqlite-core'; export const notes = sqlite.sqliteTable('notes', {});",
    },
    {
      filename: schema,
      code: "import * as sqlite from 'drizzle-orm/sqlite-core'; export const notes = sqlite['sqliteTable']('notes', {});",
    },
    {
      filename: schema,
      code: "const fake = { sqliteTable() {} }; fake.sqliteTable();",
    },
  ],
  invalid: [
    {
      filename: resolve(root, "packages/db/src/schema.ts"),
      code: "import * as sqlite from 'drizzle-orm/sqlite-core'; sqlite.sqliteTable('rogue', {});",
      errors: 1,
    },
    {
      filename: resolve(root, "packages/domains/notes/src/service.ts"),
      code: "import { sqliteTable as table } from 'drizzle-orm/sqlite-core'; table('rogue', {});",
      errors: 1,
    },
    {
      filename: schema,
      code: "import { sqliteTable } from 'drizzle-orm/sqlite-core'; sqliteTable(variable, {});",
      errors: 1,
    },
  ],
});
