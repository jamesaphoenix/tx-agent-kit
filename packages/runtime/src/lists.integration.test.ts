import { defineListQuery, Filter, type ListQueryInput } from "@tx-agent-kit/query";
import { eq, getTableColumns } from "drizzle-orm";
import { Schema } from "effect";
import { beforeAll, describe, expect, it } from "vitest";
import { connect, recordColumns, run, runListQuery, runListQueryFrom } from "./index";
import { boolean, integer, table, text, timestampMs } from "./schema";
import { env } from "./testing";

// oxlint-disable-next-line agent-kit/domain-schema -- test-only table fixture
const notes = table("list_test_notes", {
  id: text("id").primaryKey(),
  owner: text("owner").notNull(),
  title: text("title").notNull(),
  pinned: boolean("pinned").notNull(),
  score: integer("score").notNull(),
  dueAt: integer("due_at"),
  changedAt: timestampMs("changed_at").notNull(),
});

const NoteListQuery = defineListQuery({
  defaultSort: { field: "score", order: "desc" },
  sortable: ["id", "title", "pinned", "score", "dueAt", "changedAt"],
  filters: {
    title: Filter.text,
    pinned: Filter.boolean,
    score: Filter.integer,
    dueAt: Filter.nullable,
  },
});
type NoteInput = ListQueryInput<typeof NoteListQuery>;

const db = connect(env.CONTROL_DB);
const list = (input: NoteInput, owner = "me") =>
  run(
    runListQuery(db, NoteListQuery, input, {
      table: notes,
      where: eq(notes.owner, owner),
    }),
  );
type Page = Awaited<ReturnType<typeof list>>;

/** Longer than some databases take in a LIKE pattern, with a capital that not all of them know. */
const longTitle = "Beta, É and a few more words, so that this is quite a long title";

// Many rows share a value, and some have none, so that only the id decides between them.
const rows = Array.from({ length: 23 }, (_, index) => ({
  id: `n${String((index * 7) % 23).padStart(2, "0")}`,
  owner: "me",
  title: ["Alpha", longTitle, "Gamma"][index % 3],
  pinned: index % 2 === 0,
  score: index % 4,
  dueAt: index % 5 === 0 ? null : index % 3,
  changedAt: new Date(1_700_000_000_000 + (index % 6)),
}));

beforeAll(async () => {
  await env.CONTROL_DB.prepare(
    `CREATE TABLE list_test_notes (
      id text PRIMARY KEY, owner text NOT NULL, title text NOT NULL, pinned boolean NOT NULL,
      score bigint NOT NULL, due_at bigint, changed_at timestamptz(3) NOT NULL
    )`,
  ).run();
  const others = rows.map((row) => ({ ...row, id: `x${row.id}`, owner: "somebody else" }));
  for (const row of [...rows, ...others]) await db.insert(notes).values(row);
});

/** Follows one of the cursors from a page until there is none. */
const follow = async (
  first: Page,
  input: NoteInput,
  cursorOf: (page: Page) => string | null,
) => {
  const pages = [first];
  for (let cursor = cursorOf(first); cursor !== null; cursor = cursorOf(pages[pages.length - 1])) {
    pages.push(await list({ ...input, cursor }));
  }
  return pages;
};

describe("a list", () => {
  it.each(
    NoteListQuery.InputSchema.fields.sortBy.schema.members[0].literals.flatMap((sortBy) =>
      (["asc", "desc"] as const).map((sortOrder) => ({ sortBy, sortOrder })),
    ),
  )("returns every row once, forwards and backwards, by $sortBy $sortOrder", async (sort) => {
    const { sortBy, sortOrder } = sort;
    const direction = sortOrder === "asc" ? 1 : -1;
    const expected = [...rows]
      .sort((a, b) => {
        const [left, right] = [a[sortBy], b[sortBy]];
        if (left === null || right === null) {
          // A row without a value comes last, whatever the direction.
          if (left !== right) return left === null ? 1 : -1;
        } else if (left.valueOf() !== right.valueOf()) {
          return left < right ? -direction : direction;
        }
        return a.id < b.id ? -direction : direction;
      })
      .map((row) => row.id);

    const input = { ...sort, limit: 5 };
    const forwards = await follow(await list(input), input, (page) => page.nextCursor);
    const lastPage = forwards[forwards.length - 1];
    const backwards = await follow(lastPage, input, (page) => page.prevCursor);

    expect(forwards.flatMap((page) => page.items.map((row) => row.id))).toEqual(expected);
    expect(backwards.map((page) => page.items).reverse()).toEqual(
      forwards.map((page) => page.items),
    );
  });

  it("has 25 rows in its own order when the caller asks for nothing", async () => {
    const page = await list({});
    expect(page.items).toHaveLength(23);
    expect(page.items[0].score).toBe(3);
    expect(page).toMatchObject({ nextCursor: null, prevCursor: null });
    expect(page).not.toHaveProperty("total");
  });

  it.each<[NoteInput["filters"], (row: (typeof rows)[number]) => boolean]>([
    [{ title: { eq: "Alpha" } }, (row) => row.title === "Alpha"],
    [{ title: { in: ["Alpha", longTitle] } }, (row) => row.title !== "Gamma"],
    [{ title: { contains: "AMM" } }, (row) => row.title === "Gamma"],
    [{ title: { contains: longTitle.slice(1) } }, (row) => row.title === longTitle],
    [{ title: { startsWith: "al" } }, (row) => row.title === "Alpha"],
    [{ title: { startsWith: longTitle } }, (row) => row.title === longTitle],
    [{ title: { startsWith: "lpha" } }, () => false],
    [{ title: { contains: "_" } }, () => false],
    [{ title: { contains: "%" } }, () => false],
    [{ title: { contains: "\\" } }, () => false],
    [{ pinned: { eq: true } }, (row) => row.pinned],
    [{ score: { gt: 1, lte: 3 } }, (row) => row.score > 1],
    [{ score: { gte: 1, lt: 3 } }, (row) => row.score === 1 || row.score === 2],
    [{ score: { in: [0, 3] } }, (row) => row.score === 0 || row.score === 3],
    [{ dueAt: { isNull: true } }, (row) => row.dueAt === null],
    [{ dueAt: { isNull: false }, pinned: { eq: false } }, (row) => row.dueAt !== null && !row.pinned],
    [{ title: undefined, score: {} }, () => true],
  ])("finds the rows that match %j, and counts them all", async (filters, matches) => {
    const page = await list({ filters, sortBy: "id", sortOrder: "asc", limit: 100, includeTotal: true });
    const expected = rows.filter(matches).map((row) => row.id).sort();
    expect(page.items.map((row) => row.id)).toEqual(expected);
    expect(page.total).toBe(expected.length);
    expect(await list({ filters, limit: 1, includeTotal: true })).toMatchObject({
      total: expected.length,
    });
  });

  it("refuses a cursor from another owner, list, order or filter, and one that somebody changed", async () => {
    const input = { limit: 5, sortBy: "score", filters: { pinned: { eq: true } } } as const;
    const cursor = (await list(input)).nextCursor ?? "";
    expect((await list({ ...input, cursor })).items).toHaveLength(5);

    const others = runListQueryFrom(db, NoteListQuery, { ...input, cursor }, {
      columns: { ...getTableColumns(notes), id: getTableColumns(other).id },
      from: () => db.select().from(notes),
      where: eq(notes.owner, "me"),
    });
    const text = Schema.StringFromBase64Url;
    const changed = Schema.decodeSync(text)(cursor).replace('"n', '"m');
    for (const attempt of [
      list({ ...input, cursor }, "somebody else"),
      list({ ...input, cursor, sortBy: "id" }),
      list({ ...input, cursor, sortOrder: "asc" }),
      list({ ...input, cursor, filters: { pinned: { eq: false } } }),
      list({ ...input, cursor: Schema.encodeSync(text)(changed) }),
      list({ ...input, cursor: "invalid" }),
      list({ ...input, cursor: "" }),
      run(others),
    ]) {
      await expect(attempt).rejects.toMatchObject({
        code: "invalid",
        message: expect.stringContaining("Cursor belongs to another list"),
      });
    }
  });

  it.each(["id", "dueAt"] as const)("leads back from a page whose rows are gone, by %s", async (sortBy) => {
    const owner = `forgetful ${sortBy}`;
    const [a, b, c] = ["a", "b", "c"].map((letter) => `${sortBy} ${letter}`);
    await db.insert(notes).values([a, b, c].map((id) => ({ ...rows[0], id, owner, dueAt: null })));
    const read = (cursor: string | null) =>
      list({ limit: 1, sortBy, sortOrder: "asc", cursor: cursor ?? undefined }, owner);
    const second = await read((await read(null)).nextCursor);
    expect(second.items).toMatchObject([{ id: b }]);

    await db.delete(notes).where(eq(notes.id, c));
    const pastTheEnd = await read(second.nextCursor);
    expect(pastTheEnd).toEqual({ items: [], nextCursor: null, prevCursor: expect.any(String) });
    expect((await read(pastTheEnd.prevCursor)).items).toMatchObject([{ id: b }]);

    await db.delete(notes).where(eq(notes.id, a));
    const beforeTheStart = await read(second.prevCursor);
    expect(beforeTheStart).toEqual({ items: [], nextCursor: expect.any(String), prevCursor: null });
    expect((await read(beforeTheStart.nextCursor)).items).toMatchObject([{ id: b }]);
  });

  it("does not compile with a name that is no column, or without saying who may see what", () => {
    const sort = { defaultSort: { field: "id", order: "asc" }, sortable: ["id"] } as const;
    const misspeltFilter = defineListQuery({ ...sort, filters: { titel: Filter.text } });
    const misspeltSort = defineListQuery({ ...sort, sortable: ["id", "scoer"], filters: {} });
    expect([
      // @ts-expect-error the table has no such column
      () => runListQuery(db, misspeltFilter, {}, { table: notes, where: undefined }),
      // @ts-expect-error the table has no such column
      () => runListQuery(db, misspeltSort, {}, { table: notes, where: undefined }),
      // @ts-expect-error which rows may this caller see?
      () => runListQuery(db, NoteListQuery, {}, { table: notes }),
    ]).toHaveLength(3);
  });

  it("selects only the columns a record shows", () => {
    const columns = getTableColumns(notes);
    const Note = Schema.Struct({ title: Schema.String, id: Schema.String });
    expect(recordColumns(notes, Note)).toEqual({ id: columns.id, title: columns.title });
    // @ts-expect-error the table has no "votes" column
    recordColumns(notes, Schema.Struct({ votes: Schema.Finite }));
  });
});

// oxlint-disable-next-line agent-kit/domain-schema -- test-only table fixture
const other = table("list_test_others", { id: text("id").primaryKey() });
