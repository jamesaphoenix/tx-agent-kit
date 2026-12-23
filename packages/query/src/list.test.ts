import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { defineListQuery, Filter, readEveryPage, type ListQueryInput } from "./index";

const NoteListQuery = defineListQuery({
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "title"],
  filters: {
    title: Filter.text,
    status: Filter.enum(["open", "done"]),
    pinned: Filter.boolean,
    score: Filter.integer,
    readAt: Filter.nullable,
  },
});
type NoteInput = ListQueryInput<typeof NoteListQuery>;

describe("the query string of a list", () => {
  // An HTTP endpoint reads its query string through the same kind of codec, from text to values.
  const query = Schema.toCodecStringTree(NoteListQuery.QuerySchema);
  const strict = { onExcessProperty: "error" } as const;
  const decode = Schema.decodeUnknownEffect(query, strict);

  it.effect("sends and reads every input a list takes", () =>
    Effect.gen(function* () {
      const input: NoteInput = {
        limit: 15,
        cursor: "abc",
        sortBy: "title",
        sortOrder: "asc",
        includeTotal: true,
        filters: {
          title: { eq: "a", in: ["a,b", "c"], contains: "hello", startsWith: "he" },
          status: { eq: "open", in: ["open", "done"] },
          pinned: { eq: false },
          score: { eq: 7, in: [10, 20], gt: 1, gte: 5, lt: 100, lte: 99 },
          readAt: { isNull: true },
        },
      };
      const fields = yield* Schema.encodeEffect(query, strict)(input);
      expect(fields).toEqual({
        limit: "15",
        cursor: "abc",
        sortBy: "title",
        sortOrder: "asc",
        includeTotal: "true",
        "filter.title.eq": "a",
        "filter.title.in": ["a,b", "c"],
        "filter.title.contains": "hello",
        "filter.title.startsWith": "he",
        "filter.status.eq": "open",
        "filter.status.in": ["open", "done"],
        "filter.pinned.eq": "false",
        "filter.score.eq": "7",
        "filter.score.in": ["10", "20"],
        "filter.score.gt": "1",
        "filter.score.gte": "5",
        "filter.score.lt": "100",
        "filter.score.lte": "99",
        "filter.readAt.isNull": "true",
      });
      expect(yield* decode(fields)).toEqual(input);
      expect(yield* decode({})).toEqual({});
    }),
  );

  it.effect("leaves out what the caller left undefined", () =>
    Effect.gen(function* () {
      const input: NoteInput = {
        cursor: undefined,
        filters: { status: undefined, title: { eq: "a", contains: undefined } },
      };
      expect(yield* Schema.encodeEffect(query, strict)(input)).toEqual({ "filter.title.eq": "a" });
    }),
  );

  it.effect("takes 50 filter values in all, whichever filters they are for", () =>
    Effect.gen(function* () {
      const numbers = (length: number) => Array.from({ length }, (_, index) => `${index}`);
      const fields = {
        "filter.title.in": numbers(40),
        "filter.score.in": numbers(8),
        "filter.score.gte": "1",
        "filter.status.eq": "open",
      };
      expect((yield* decode(fields)).filters?.title?.in).toHaveLength(40);

      const error = yield* Effect.flip(decode({ ...fields, "filter.pinned.eq": "true" }));
      expect(error.message).toContain("at most 50 filter values");
    }),
  );

  it.effect.each<[string, string | string[]]>([
    ["limit", "0"],
    ["limit", "101"],
    ["limit", "1.5"],
    ["limit", ""],
    ["sortBy", "password"],
    ["sortOrder", "up"],
    ["includeTotal", "maybe"],
    ["filter.title.in", []],
    ["filter.title.in", Array.from({ length: 51 }, String)],
    ["filter.status.eq", "archived"],
    ["filter.status.contains", "open"],
    ["filter.pinned.eq", "maybe"],
    ["filter.score.gte", "1.5"],
    ["filter.score.gte", "1e30"],
    ["filter.score.gte", "NaN"],
    ["filter.score.gte", ""],
    ["filter.readAt.isNull", "maybe"],
    ["filter.password.eq", "x"],
    ["filter.__proto__.eq", "x"],
    ["filter.constructor.eq", "x"],
    ["filter.status", "open"],
    ["status", "open"],
    ["offset", "10"],
  ])("names the parameter when %s=%s is wrong", ([name, value]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(decode({ [name]: value }));
      expect(error.message).toContain(name);
    }),
  );
});

it.effect("reads every page of a list, from the first to the one without a next cursor", () =>
  Effect.gen(function* () {
    const pages = [
      { items: [1, 2], nextCursor: "second" },
      { items: [3, 4], nextCursor: "third" },
      { items: [5], nextCursor: null },
    ];
    const asked: { limit: number; cursor?: string }[] = [];
    const rows = yield* readEveryPage((paging) => {
      asked.push(paging);
      return Effect.succeed(pages[asked.length - 1]);
    });
    expect(rows).toEqual([1, 2, 3, 4, 5]);
    expect(asked).toEqual([
      { limit: 100 },
      { limit: 100, cursor: "second" },
      { limit: 100, cursor: "third" },
    ]);
  }),
);
