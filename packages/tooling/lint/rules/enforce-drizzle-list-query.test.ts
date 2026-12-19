import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./enforce-drizzle-list-query.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
const root = process.cwd();
const domainService = resolve(root, "packages/domains/notes/src/service.ts");
const domainSubService = resolve(
  root,
  "packages/domains/email/src/campaigns.ts",
);
const domainTest = resolve(root, "packages/domains/notes/src/service.test.ts");
const queryDrizzle = resolve(root, "packages/query/src/drizzle.ts");

new RuleTester({ cwd: root }).run("enforce-drizzle-list-query", rule, {
  valid: [
    {
      filename: domainService,
      code: "const page = runListQuery(db, notes, NotesListQuery, input, { scopeKey: 't1', where: [] });",
    },
    {
      filename: domainService,
      code: "const rows = db.select().from(notes).where(eq(notes.tenantId, tenantId)).limit(100);",
    },
    {
      filename: queryDrizzle,
      code: "const rows = selectFrom.where(where).orderBy(...orderBy).limit(limit).offset(offset);",
    },
    {
      filename: domainTest,
      code: "const rows = db.select().from(notes).limit(10).offset(20);",
    },
  ],
  invalid: [
    {
      filename: domainService,
      code: "const rows = db.select().from(notes).where(cond).orderBy(desc(notes.createdAt)).limit(25).offset(50);",
      errors: [{ messageId: "rawOffset" }],
    },
    {
      filename: domainSubService,
      code: "const rows = db.select().from(campaigns).limit(compiled.limit).offset(compiled.offset);",
      errors: [{ messageId: "rawOffset" }],
    },
  ],
});
