import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { factoryNames } from "./factories";
import { parseSchemaTableSpecs, syncFactories } from "./sync-factories";

it("infers non-null FK and ownership required columns without DB defaults from schema and schema.internal", () => {
  const specs = parseSchemaTableSpecs(
    "packages/domains/notes/src/schema.ts",
    `
    import { table, text, integer, primaryKey } from "@tx-agent-kit/runtime/schema";
    export const notes = table("notes", {
      id: text("id").primaryKey(),
      tenantId: text("tenant_id").notNull(),
      authorId: text("author_id").notNull(),
      reviewerId: text("reviewer_id"),
      parentCode: text("parent_code").notNull().references(() => other.code),
      status: text("status").notNull().default("draft"),
      title: text("title").notNull(),
      createdAt: integer("created_at").notNull(),
    });
    export const noteMembers = table(
      "note_members",
      {
        tenantId: text("tenant_id").notNull(),
        noteId: text("note_id").notNull(),
        role: text("role").notNull().default("viewer"),
      },
      (t) => [primaryKey({ columns: [t.tenantId, t.noteId] })],
    );
    `,
  );

  expect(specs).toEqual([
    {
      owner: "notes",
      symbol: "notes",
      sqlName: "notes",
      schemaFile: "schema",
      path: "packages/domains/notes/src/schema.ts",
      requiredColumns: ["tenantId", "authorId", "parentCode"],
    },
    {
      owner: "notes",
      symbol: "noteMembers",
      sqlName: "note_members",
      schemaFile: "schema",
      path: "packages/domains/notes/src/schema.ts",
      requiredColumns: ["tenantId", "noteId"],
    },
  ]);
});

it("detects missing factories and scaffolds makeTableFactory entries with --fix for both new and existing testing.ts files", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "agent-kit-sync-factories-"));
  try {
    await mkdir(join(fixture, "packages/domains/notes/src"), {
      recursive: true,
    });
    await mkdir(join(fixture, "packages/domains/tokens/src"), {
      recursive: true,
    });

    await writeFile(
      join(fixture, "packages/domains/notes/src/schema.ts"),
      `import { table, tenantTable, text } from "@tx-agent-kit/runtime/schema";
export const notes = table("notes", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  title: text("title").notNull(),
});
export const noteComments = tenantTable("note_comments", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  noteId: text("note_id").notNull(),
  body: text("body").notNull(),
});
`,
    );
    await writeFile(
      join(fixture, "packages/domains/notes/src/testing.ts"),
      `import { notes } from "./schema";
export const createNotesFactory = (opts: { tenantId: string }) => ({ id: "1", title: "t", ...opts });
export const testFactories = {
  "notes": createNotesFactory,
} as const;
`,
    );

    await writeFile(
      join(fixture, "packages/domains/tokens/src/schema.internal.ts"),
      `import { pgTable, text } from "drizzle-orm/pg-core";
export const apiTokens = pgTable("api_tokens", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  userId: text("user_id").notNull(),
  hash: text("hash").notNull(),
});
`,
    );

    const checkBefore = await syncFactories(fixture, { fix: false });
    expect(checkBefore.missing.map((t) => `${t.owner}.${t.sqlName}`)).toEqual([
      "notes.note_comments",
      "tokens.api_tokens",
    ]);
    expect(checkBefore.updatedFiles).toEqual([]);

    const fixed = await syncFactories(fixture, { fix: true });
    expect(fixed.updatedFiles).toEqual([
      "packages/domains/notes/src/testing.ts",
      "packages/domains/tokens/src/testing.ts",
    ]);

    const notesTesting = await readFile(
      join(fixture, "packages/domains/notes/src/testing.ts"),
      "utf8",
    );
    expect(notesTesting).toContain(
      'import { makeTableFactory } from "@tx-agent-kit/testing";',
    );
    expect(notesTesting).toContain("import { notes, noteComments } from \"./schema\";");
    expect(notesTesting).toContain(
      'export const createNoteCommentsFactory = makeTableFactory(noteComments, { required: ["tenantId", "noteId"] });',
    );
    expect(factoryNames(notesTesting)).toEqual(["notes", "note_comments"]);

    const tokensTesting = await readFile(
      join(fixture, "packages/domains/tokens/src/testing.ts"),
      "utf8",
    );
    expect(tokensTesting).toContain(
      'import { apiTokens } from "./schema.internal";',
    );
    expect(tokensTesting).toContain(
      'export const createApiTokensFactory = makeTableFactory(apiTokens, { required: ["tenantId", "userId"] });',
    );
    expect(factoryNames(tokensTesting)).toEqual(["api_tokens"]);

    const checkAfter = await syncFactories(fixture, { fix: false });
    expect(checkAfter.missing).toEqual([]);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
