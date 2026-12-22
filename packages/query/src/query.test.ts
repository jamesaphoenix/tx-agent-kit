import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assert, describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { eq, getTableColumns, type SQL } from "drizzle-orm";
import {
  bigint,
  boolean,
  integer,
  PgDialect,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import {
  integer as sqliteInteger,
  SQLiteDialect,
  sqliteTable,
  text as sqliteText,
} from "drizzle-orm/sqlite-core";
import {
  decodeBase64Url,
  decodeCursor,
  defineListQuery,
  encodeBase64Url,
  encodeCursor,
  Filter,
  QueryError,
  QueryExecutionError,
  readEveryPage,
  scopeHash,
  type ListPage,
  type ListQueryInput,
} from "./index";
import {
  compileListQuery,
  escapeLikePattern,
  recordColumns,
  runListQuery,
  runListQueryFrom,
  type DrizzleListDatabase,
  type DrizzleSelectFromChain,
} from "./drizzle";

function present<T>(value: T | null | undefined): T {
  assert.exists(value);
  return value;
}

// oxlint-disable-next-line agent-kit/domain-schema -- test-only table fixture
const pgItems = pgTable("items", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  title: text("title").notNull(),
  status: text("status", { enum: ["open", "in_progress", "done"] }).notNull(),
  score: integer("score").notNull(),
  priority: integer("priority"),
  featured: boolean("featured").notNull(),
  createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull(),
  updatedMs: bigint("updated_ms", { mode: "number" }).notNull(),
});

// oxlint-disable-next-line agent-kit/domain-schema -- test-only table fixture
const sqliteItems = sqliteTable("items", {
  id: sqliteText("id").primaryKey(),
  tenantId: sqliteText("tenant_id").notNull(),
  title: sqliteText("title").notNull(),
  status: sqliteText("status", { enum: ["open", "in_progress", "done"] }).notNull(),
  score: sqliteInteger("score").notNull(),
  priority: sqliteInteger("priority"),
  featured: sqliteInteger("featured", { mode: "boolean" }).notNull(),
  createdAt: sqliteInteger("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedMs: sqliteInteger("updated_ms").notNull(),
});

const itemsQuery = defineListQuery({
  name: "items.list",
  defaultLimit: 20,
  maxLimit: 50,
  maxOffset: 500,
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "score", "priority", "title", "id"] as const,
  filters: {
    title: Filter.text(),
    score: Filter.number(),
    featured: Filter.boolean(),
    priority: Filter.nullable(),
    status: Filter.enum(["open", "in_progress", "done"] as const),
    createdAt: Filter.date(),
    updatedMs: Filter.date(),
  },
});

const pgDialect = new PgDialect();
const sqliteDialect = new SQLiteDialect();

const pgMapping = (tenantId: string) => ({
  columns: getTableColumns(pgItems),
  scope: {
    scopeKey: tenantId,
    where: [eq(pgItems.tenantId, tenantId)],
  },
  dialect: "pg" as const,
});

const sqliteMapping = (tenantId: string) => ({
  columns: getTableColumns(sqliteItems),
  scope: {
    scopeKey: tenantId,
    where: [eq(sqliteItems.tenantId, tenantId)],
  },
  dialect: "sqlite" as const,
});

describe("@tx-agent-kit/query", () => {
  describe("browser safety and error contract", () => {
    it("has zero node:*, Buffer, or database driver usage across @tx-agent-kit/query sources", () => {
      for (const browserFile of ["core.ts", "index.ts", "record.ts"]) {
        const source = readFileSync(
          resolve(import.meta.dirname, browserFile),
          "utf8",
        );
        expect(source).not.toMatch(/drizzle-orm/);
        expect(source).not.toMatch(/\.\/drizzle/);
        expect(source).not.toMatch(/from\s+["']node:/);
        expect(source).not.toMatch(/\bBuffer\b/);
      }

      const drizzleSource = readFileSync(
        resolve(import.meta.dirname, "drizzle.ts"),
        "utf8",
      );
      expect(drizzleSource).not.toMatch(/from\s+["']node:/);
      expect(drizzleSource).not.toMatch(/\bBuffer\b/);
      expect(drizzleSource).not.toMatch(
        /drizzle-orm\/(?:node-postgres|d1|postgres-js|better-sqlite3|libsql|migrator)/,
      );
    });

    it("defines QueryError with _tag, code, and httpApiStatus 400", () => {
      const err = new QueryError({
        code: "INVALID_CURSOR",
        message: "Bad cursor",
      });
      expect(err._tag).toBe("QueryError");
      expect(err.code).toBe("INVALID_CURSOR");
      expect(err.httpApiStatus).toBe(400);
      expect(err instanceof Error).toBe(true);
    });
  });

  describe("base64url, scopeHash, and cursor security", () => {
    it.effect("round-trips UTF-8 and unicode values through base64url and cursors", () =>
      Effect.gen(function* () {
        const unicode = "hello 🌍 日本語 café € quotes \"'\\ %_";
        const encoded = encodeBase64Url(unicode);
        expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
        const decoded = yield* decodeBase64Url(encoded);
        expect(decoded).toBe(unicode);

        const scope = scopeHash({
          name: "items.list",
          tenant: "tenant-1",
          sort: ["title:asc"],
        });
        expect(scope).toMatch(/^[0-9a-f]{16}$/);

        const token = encodeCursor({
          scopeHash: scope,
          direction: "forward",
          values: [unicode, 42, true, null],
          id: "item-🚀-99",
        });
        const payload = yield* decodeCursor(token, scope);
        expect(payload).toEqual({
          version: 1,
          scopeHash: scope,
          direction: "forward",
          values: [unicode, 42, true, null],
          id: "item-🚀-99",
        });
      }),
    );

    it("computes deterministic, key-order-independent scope hashes", () => {
      const a = scopeHash({ b: 2, a: "x", nested: { z: true, y: null } });
      const b = scopeHash({ a: "x", nested: { y: null, z: true }, b: 2 });
      const c = scopeHash({ a: "x", nested: { y: null, z: false }, b: 2 });
      expect(a).toBe(b);
      expect(a).not.toBe(c);
    });

    it.effect("detects tampered, malformed, and oversized cursors", () =>
      Effect.gen(function* () {
        const scope = scopeHash(["items.list", "tenant-a"]);
        const token = encodeCursor({
          scopeHash: scope,
          direction: "forward",
          values: ["alpha"],
          id: "id-1",
        });

        // Malformed base64url characters
        const badChars = yield* Effect.flip(decodeCursor("not valid!@#", scope));
        expect(badChars.code).toBe("INVALID_CURSOR");

        // Oversized cursor
        const huge = yield* Effect.flip(decodeCursor("a".repeat(9000), scope));
        expect(huge.code).toBe("INVALID_CURSOR");

        // Decoded JSON payload modified without updating checksum
        const rawJson = yield* decodeBase64Url(token);
        const tamperedJson = rawJson.replace("id-1", "id-2");
        const tamperedToken = encodeBase64Url(tamperedJson);
        const tamperErr = yield* Effect.flip(decodeCursor(tamperedToken, scope));
        expect(tamperErr.code).toBe("INVALID_CURSOR");
      }),
    );

    it.effect("rejects cursor reuse across tenants, sorts, or filters with CURSOR_SCOPE_MISMATCH", () =>
      Effect.gen(function* () {
        const compiledA = yield* compileListQuery(
          itemsQuery,
          { limit: 2, filters: { status: { eq: "open" } } },
          pgMapping("tenant-a"),
        );
        const pageA = compiledA.finalize([
          {
            id: "1",
            createdAt: new Date("2026-01-03T00:00:00.000Z"),
            score: 10,
            priority: 1,
            title: "A",
          },
          {
            id: "2",
            createdAt: new Date("2026-01-02T00:00:00.000Z"),
            score: 20,
            priority: 2,
            title: "B",
          },
          {
            id: "3",
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            score: 30,
            priority: 3,
            title: "C",
          },
        ]);
        const cursorFromA = pageA.nextCursor;
        assert.exists(cursorFromA);

        // Different tenant
        const tenantMismatch = yield* Effect.flip(
          compileListQuery(
            itemsQuery,
            { cursor: cursorFromA, filters: { status: { eq: "open" } } },
            pgMapping("tenant-b"),
          ),
        );
        expect(tenantMismatch.code).toBe("CURSOR_SCOPE_MISMATCH");

        // Different filter
        const filterMismatch = yield* Effect.flip(
          compileListQuery(
            itemsQuery,
            { cursor: cursorFromA, filters: { status: { eq: "done" } } },
            pgMapping("tenant-a"),
          ),
        );
        expect(filterMismatch.code).toBe("CURSOR_SCOPE_MISMATCH");

        // Different sort
        const sortMismatch = yield* Effect.flip(
          compileListQuery(
            itemsQuery,
            {
              cursor: cursorFromA,
              sortBy: "score",
              sortOrder: "asc",
              filters: { status: { eq: "open" } },
            },
            pgMapping("tenant-a"),
          ),
        );
        expect(sortMismatch.code).toBe("CURSOR_SCOPE_MISMATCH");

        // Same scope with different limit is allowed
        const sameScope = yield* compileListQuery(
          itemsQuery,
          { limit: 10, cursor: cursorFromA, filters: { status: { eq: "open" } } },
          pgMapping("tenant-a"),
        );
        expect(sameScope.requestedLimit).toBe(10);
        expect(sameScope.limit).toBe(11);
      }),
    );
  });

  describe("validation and conflicting pagination rejection", () => {
    it.effect("rejects conflicting pagination combinations, invalid limits, invalid offsets, and invalid sorts", () =>
      Effect.gen(function* () {
        const cursorOffset = yield* Effect.flip(
          compileListQuery(
            itemsQuery,
            { cursor: "abc", offset: 10 },
            pgMapping("t1"),
          ),
        );
        expect(cursorOffset.code).toBe("CONFLICTING_PAGINATION");

        const cursorAfter = yield* Effect.flip(
          compileListQuery(
            itemsQuery,
            { cursor: "abc", afterId: "id-1" },
            pgMapping("t1"),
          ),
        );
        expect(cursorAfter.code).toBe("CONFLICTING_PAGINATION");

        const afterBefore = yield* Effect.flip(
          compileListQuery(
            itemsQuery,
            { afterId: "id-1", beforeId: "id-2" },
            pgMapping("t1"),
          ),
        );
        expect(afterBefore.code).toBe("CONFLICTING_PAGINATION");

        const offsetBefore = yield* Effect.flip(
          compileListQuery(
            itemsQuery,
            { offset: 5, beforeId: "id-2" },
            pgMapping("t1"),
          ),
        );
        expect(offsetBefore.code).toBe("CONFLICTING_PAGINATION");

        const offsetTooLarge = yield* Effect.flip(
          compileListQuery(itemsQuery, { offset: 501 }, pgMapping("t1")),
        );
        expect(offsetTooLarge.code).toBe("OFFSET_TOO_LARGE");

        const negativeOffset = yield* Effect.flip(
          compileListQuery(itemsQuery, { offset: -1 }, pgMapping("t1")),
        );
        expect(negativeOffset.code).toBe("OFFSET_TOO_LARGE");

        const limitTooLarge = yield* Effect.flip(
          compileListQuery(itemsQuery, { limit: 51 }, pgMapping("t1")),
        );
        expect(limitTooLarge.code).toBe("INVALID_LIMIT");

        const limitZero = yield* Effect.flip(
          compileListQuery(itemsQuery, { limit: 0 }, pgMapping("t1")),
        );
        expect(limitZero.code).toBe("INVALID_LIMIT");

        const invalidSort = yield* Effect.flip(
          compileListQuery(
            itemsQuery,
            { sortBy: "nonexistent" },
            pgMapping("t1"),
          ),
        );
        expect(invalidSort.code).toBe("INVALID_SORT");

        const tooManySorts = yield* Effect.flip(
          compileListQuery(
            itemsQuery,
            {
              sorts: [
                { field: "createdAt", order: "desc" },
                { field: "score", order: "asc" },
                { field: "priority", order: "desc" },
                { field: "title", order: "asc" },
                { field: "id", order: "asc" },
              ],
            },
            pgMapping("t1"),
          ),
        );
        expect(tooManySorts.code).toBe("INVALID_SORT");

        const dupSort = yield* Effect.flip(
          compileListQuery(
            itemsQuery,
            {
              sorts: [
                { field: "score", order: "asc" },
                { field: "score", order: "desc" },
              ],
            },
            pgMapping("t1"),
          ),
        );
        expect(dupSort.code).toBe("INVALID_SORT");
      }),
    );
  });

  describe("filters and LIKE escaping across pg and sqlite dialects", () => {
    it("escapes backslash, percent, and underscore characters", () => {
      expect(escapeLikePattern("100%_test\\path")).toBe(
        "100\\%\\_test\\\\path",
      );
    });

    it.effect("compiles every filter kind for Postgres with mandatory tenant scope first", () =>
      Effect.gen(function* () {
        const compiled = yield* compileListQuery(
          itemsQuery,
          {
            filters: {
              title: {
                contains: "50%_off\\deal",
                startsWith: "sale_100%",
              },
              score: { gte: 10, lt: 100, in: [10, 20, 30] },
              featured: { eq: true },
              priority: { isNull: true },
              status: { eq: "open", in: ["open", "in_progress"] },
              createdAt: { gte: "2026-01-01T00:00:00.000Z" },
              updatedMs: { lt: "2026-06-01T00:00:00.000Z" },
            },
          },
          pgMapping("tenant-pg"),
        );

        expect(compiled.where).toBeDefined();
        const query = pgDialect.sqlToQuery(present(compiled.where));
        // Tenant scope is the very first predicate and param
        expect(query.sql).toContain('"items"."tenant_id" = $1');
        expect(query.params[0]).toBe("tenant-pg");
        // Postgres uses ilike with escaped LIKE wildcards
        expect(query.sql).toContain('"items"."title" ilike');
        expect(query.params).toContain("%50\\%\\_off\\\\deal%");
        expect(query.params).toContain("sale\\_100\\%%");
        expect(query.sql).toContain('"items"."priority" is null');
        // Date column receives a Date (mapped to ISO string by PgTimestamp.mapToDriverValue), bigint epoch ms column gets epoch ms number
        expect(query.params).toContain("2026-01-01T00:00:00.000Z");
        expect(query.params).toContain(Date.parse("2026-06-01T00:00:00.000Z"));
      }),
    );

    it.effect("compiles case-insensitive LIKE with escape for SQLite dialect", () =>
      Effect.gen(function* () {
        const compiled = yield* compileListQuery(
          itemsQuery,
          {
            filters: {
              title: { contains: "Alpha_100%\\X", startsWith: "Pre_" },
              priority: { isNull: false },
              status: { in: [] },
            },
          },
          sqliteMapping("tenant-d1"),
        );

        expect(compiled.where).toBeDefined();
        const query = sqliteDialect.sqlToQuery(present(compiled.where));
        expect(query.sql).toContain('lower("items"."title") like ? escape ?');
        expect(query.params).toContain("%alpha\\_100\\%\\\\x%");
        expect(query.params).toContain("pre\\_%");
        expect(query.params).toContain("\\");
        // Empty `in` compiles safely to `1 = 0` instead of invalid SQL `IN ()`
        expect(query.sql).toContain("1 = 0");
        expect(query.sql).toContain('"items"."priority" is not null');
      }),
    );

    it.effect("rejects invalid filter values (bad enum, bad date, oversized in list)", () =>
      Effect.gen(function* () {
        const badDate = yield* Effect.flip(
          compileListQuery(
            itemsQuery,
            { filters: { createdAt: { gte: "2026-02-31" } } },
            pgMapping("t1"),
          ),
        );
        expect(badDate.code).toBe("INVALID_FILTER");

        const tooManyIn = yield* Effect.flip(
          compileListQuery(
            itemsQuery,
            {
              filters: {
                title: { in: Array.from({ length: 101 }, (_, i) => `v-${i}`) },
              },
            },
            pgMapping("t1"),
          ),
        );
        expect(tooManyIn.code).toBe("INVALID_FILTER");
      }),
    );
  });

  describe("multi-sort, tie-breaker, key seek, NULL-safe keyset, and bidirectional pagination", () => {
    it.effect("always appends idColumn tie-breaker unless sort already ends with idColumn", () =>
      Effect.gen(function* () {
        const multi = yield* compileListQuery(
          itemsQuery,
          {
            sorts: [
              { field: "priority", order: "desc" },
              { field: "score", order: "asc" },
            ],
          },
          pgMapping("t1"),
        );
        const orderSqls = multi.orderBy.map((o) => pgDialect.sqlToQuery(o).sql);
        expect(orderSqls).toEqual([
          '"items"."priority" desc',
          '"items"."score" asc',
          '"items"."id" desc',
        ]);

        const byIdOnly = yield* compileListQuery(
          itemsQuery,
          { sortBy: "id", sortOrder: "asc" },
          pgMapping("t1"),
        );
        expect(byIdOnly.orderBy.map((o) => pgDialect.sqlToQuery(o).sql)).toEqual([
          '"items"."id" asc',
        ]);
      }),
    );

    it.effect("generates NULL-safe keyset SQL for Postgres and SQLite", () =>
      Effect.gen(function* () {
        const firstPg = yield* compileListQuery(
          itemsQuery,
          { limit: 2, sortBy: "priority", sortOrder: "asc" },
          pgMapping("t1"),
        );
        const page = firstPg.finalize([
          { id: "a", priority: 1 },
          { id: "b", priority: null },
          { id: "c", priority: null },
        ]);
        // Cursor at priority = null, id = "b" under Postgres ASC (NULLS LAST)
        const nextPg = yield* compileListQuery(
          itemsQuery,
          {
            limit: 2,
            sortBy: "priority",
            sortOrder: "asc",
            cursor: present(page.nextCursor),
          },
          pgMapping("t1"),
        );
        const pgSql = pgDialect.sqlToQuery(present(nextPg.where)).sql;
        expect(pgSql).toContain('"items"."priority" is null');
        expect(pgSql).toContain('"items"."id" >');

        // Same cursor under SQLite ASC (NULLS FIRST): non-nulls come strictly after NULL
        const firstSq = yield* compileListQuery(
          itemsQuery,
          { limit: 2, sortBy: "priority", sortOrder: "asc" },
          sqliteMapping("t1"),
        );
        const pageSq = firstSq.finalize([
          { id: "a", priority: null },
          { id: "b", priority: null },
          { id: "c", priority: 1 },
        ]);
        const nextSq = yield* compileListQuery(
          itemsQuery,
          {
            limit: 2,
            sortBy: "priority",
            sortOrder: "asc",
            cursor: present(pageSq.nextCursor),
          },
          sqliteMapping("t1"),
        );
        const sqSql = sqliteDialect.sqlToQuery(present(nextSq.where)).sql;
        expect(sqSql).toContain('"items"."priority" is not null');
        expect(sqSql).toContain('"items"."priority" is null');
      }),
    );

    it.effect("supports full forward and backward multi-page traversal with finalize()", () =>
      Effect.gen(function* () {
        const dataset = [
          { id: "1", score: 10 },
          { id: "2", score: 20 },
          { id: "3", score: 20 },
          { id: "4", score: 30 },
          { id: "5", score: 40 },
        ];

        // Page 1 (forward, limit 2): DB returns 3 rows [1, 2, 3]
        const q1 = yield* compileListQuery(
          itemsQuery,
          { limit: 2, sortBy: "score", sortOrder: "asc", includeTotal: true },
          pgMapping("t1"),
        );
        expect(q1.limit).toBe(3);
        expect(q1.direction).toBe("forward");
        const p1: ListPage<{ id: string; score: number }> = q1.finalize(
          dataset.slice(0, 3),
          5,
        );
        expect(p1.items.map((r) => r.id)).toEqual(["1", "2"]);
        expect(p1.hasMore).toBe(true);
        expect(p1.prevCursor).toBeNull();
        expect(p1.nextCursor).not.toBeNull();
        expect(p1.total).toBe(5);

        // Page 2 (forward from p1.nextCursor): DB returns [3, 4, 5]
        const q2 = yield* compileListQuery(
          itemsQuery,
          { limit: 2, sortBy: "score", sortOrder: "asc", cursor: present(p1.nextCursor) },
          pgMapping("t1"),
        );
        expect(q2.direction).toBe("forward");
        const p2 = q2.finalize(dataset.slice(2, 5));
        expect(p2.items.map((r) => r.id)).toEqual(["3", "4"]);
        expect(p2.hasMore).toBe(true);
        expect(p2.prevCursor).not.toBeNull();
        expect(p2.nextCursor).not.toBeNull();

        // Page 3 (forward from p2.nextCursor): DB returns [5]
        const q3 = yield* compileListQuery(
          itemsQuery,
          { limit: 2, sortBy: "score", sortOrder: "asc", cursor: present(p2.nextCursor) },
          pgMapping("t1"),
        );
        const p3 = q3.finalize(dataset.slice(4));
        expect(p3.items.map((r) => r.id)).toEqual(["5"]);
        expect(p3.hasMore).toBe(false);
        expect(p3.nextCursor).toBeNull();
        expect(p3.prevCursor).not.toBeNull();

        // Backward from p3.prevCursor: orderBy is flipped DESC, DB returns [4, 3, 2]
        const qBack2 = yield* compileListQuery(
          itemsQuery,
          { limit: 2, sortBy: "score", sortOrder: "asc", cursor: present(p3.prevCursor) },
          pgMapping("t1"),
        );
        expect(qBack2.direction).toBe("backward");
        expect(qBack2.orderBy.map((o) => pgDialect.sqlToQuery(o).sql)).toEqual([
          '"items"."score" desc',
          '"items"."id" desc',
        ]);
        const pBack2 = qBack2.finalize([dataset[3], dataset[2], dataset[1]]);
        // Reversed back to logical ASC order
        expect(pBack2.items.map((r) => r.id)).toEqual(["3", "4"]);
        expect(pBack2.hasMore).toBe(true);
        expect(pBack2.prevCursor).not.toBeNull();
        expect(pBack2.nextCursor).not.toBeNull();

        // Backward from pBack2.prevCursor: DB returns [2, 1] (no more before!)
        const qBack1 = yield* compileListQuery(
          itemsQuery,
          {
            limit: 2,
            sortBy: "score",
            sortOrder: "asc",
            cursor: present(pBack2.prevCursor),
          },
          pgMapping("t1"),
        );
        const pBack1 = qBack1.finalize([dataset[1], dataset[0]]);
        expect(pBack1.items.map((r) => r.id)).toEqual(["1", "2"]);
        expect(pBack1.hasMore).toBe(false);
        expect(pBack1.prevCursor).toBeNull();
        expect(pBack1.nextCursor).not.toBeNull();
      }),
    );

    it.effect("leads back from a page whose rows are gone", () =>
      Effect.gen(function* () {
        const input = { limit: 2, sortBy: "score", sortOrder: "asc" } as const;
        const rows = [
          { id: "1", score: 10 },
          { id: "2", score: 20 },
          { id: "3", score: 30 },
        ];
        const first = (yield* compileListQuery(itemsQuery, input, pgMapping("t1"))).finalize(rows);

        // Row 3 was deleted after page 1 was read.
        const forward = yield* compileListQuery(
          itemsQuery,
          { ...input, cursor: present(first.nextCursor) },
          pgMapping("t1"),
        );
        const emptyEnd = forward.finalize([]);
        expect(emptyEnd.nextCursor).toBeNull();
        const back = yield* compileListQuery(
          itemsQuery,
          { ...input, cursor: present(emptyEnd.prevCursor) },
          pgMapping("t1"),
        );
        expect(back.direction).toBe("backward");

        // Every row before the cursor is gone too.
        const emptyStart = back.finalize([]);
        expect(emptyStart.prevCursor).toBeNull();
        const again = yield* compileListQuery(
          itemsQuery,
          { ...input, cursor: present(emptyStart.nextCursor) },
          pgMapping("t1"),
        );
        expect(again.direction).toBe("forward");
      }),
    );

    it.effect("compiles afterId and beforeId direct key seek", () =>
      Effect.gen(function* () {
        const afterQ = yield* compileListQuery(
          itemsQuery,
          { sortBy: "id", sortOrder: "asc", afterId: "id-5" },
          pgMapping("t1"),
        );
        expect(afterQ.direction).toBe("forward");
        expect(pgDialect.sqlToQuery(present(afterQ.where)).sql).toContain(
          '"items"."id" > $2',
        );

        const beforeQ = yield* compileListQuery(
          itemsQuery,
          { sortBy: "id", sortOrder: "asc", beforeId: "id-5" },
          pgMapping("t1"),
        );
        expect(beforeQ.direction).toBe("backward");
        expect(pgDialect.sqlToQuery(present(beforeQ.where)).sql).toContain(
          '"items"."id" < $2',
        );
        expect(
          beforeQ.orderBy.map((o) => pgDialect.sqlToQuery(o).sql),
        ).toEqual(['"items"."id" desc']);

        // Rejects afterId/beforeId on non-id sorts with INVALID_CURSOR
        const badAfterDefault = yield* Effect.flip(
          compileListQuery(itemsQuery, { afterId: "id-5" }, pgMapping("t1")),
        );
        expect(badAfterDefault.code).toBe("INVALID_CURSOR");

        const badBeforeMulti = yield* Effect.flip(
          compileListQuery(
            itemsQuery,
            {
              sorts: [
                { field: "score", order: "asc" },
                { field: "id", order: "asc" },
              ],
              beforeId: "id-5",
            },
            pgMapping("t1"),
          ),
        );
        expect(badBeforeMulti.code).toBe("INVALID_CURSOR");
      }),
    );

    it.effect("rejects out-of-range numeric date cursor values with INVALID_CURSOR", () =>
      Effect.gen(function* () {
        const baseline = yield* compileListQuery(
          itemsQuery,
          { sortBy: "createdAt", sortOrder: "desc" },
          pgMapping("t1"),
        );
        const badCursor = encodeCursor({
          scopeHash: baseline.scopeHash,
          direction: "forward",
          values: [1e20],
          id: "id-1",
        });
        const err = yield* Effect.flip(
          compileListQuery(
            itemsQuery,
            { sortBy: "createdAt", sortOrder: "desc", cursor: badCursor },
            pgMapping("t1"),
          ),
        );
        expect(err.code).toBe("INVALID_CURSOR");
      }),
    );
  });

  describe("query strings", () => {
    // An HTTP endpoint reads its query string through the same kind of codec, from text to values.
    const query = Schema.toCodecStringTree(itemsQuery.QuerySchema);
    const strict = { onExcessProperty: "error" } as const;
    const decode = Schema.decodeUnknownEffect(query, strict);
    const reasonFor = (fields: Record<string, string | string[]>) =>
      Effect.flip(decode(fields)).pipe(Effect.map((error) => error.message));

    it.effect("sends and reads every input a list takes", () =>
      Effect.gen(function* () {
        const input: ListQueryInput<typeof itemsQuery> = {
          limit: 15,
          sortBy: "score",
          sortOrder: "asc",
          sorts: [
            { field: "priority", order: "desc" },
            { field: "createdAt", order: "asc" },
          ],
          includeTotal: true,
          filters: {
            title: { contains: "hello", in: ["a,b", "c"] },
            score: { gte: 5, lte: 99, in: [10, 20] },
            featured: { eq: false },
            priority: { isNull: true },
            status: { eq: "open", in: ["open", "done"] },
            createdAt: { gt: "2026-01-01T00:00:00.000Z" },
          },
        };

        const fields = yield* Schema.encodeEffect(query, strict)(input);
        expect(fields).toEqual({
          limit: "15",
          sortBy: "score",
          sortOrder: "asc",
          sorts: "priority:desc,createdAt:asc",
          includeTotal: "true",
          "filter.title.contains": "hello",
          "filter.title.in": ["a,b", "c"],
          "filter.score.gte": "5",
          "filter.score.lte": "99",
          "filter.score.in": ["10", "20"],
          "filter.featured.eq": "false",
          "filter.priority.isNull": "true",
          "filter.status.eq": "open",
          "filter.status.in": ["open", "done"],
          "filter.createdAt.gt": "2026-01-01T00:00:00.000Z",
        });
        expect(yield* decode(fields)).toEqual(input);
        expect(yield* decode({})).toEqual({});
      }),
    );

    it.effect("leaves out what the caller left undefined", () =>
      Effect.gen(function* () {
        const input: ListQueryInput<typeof itemsQuery> = {
          cursor: undefined,
          filters: { status: undefined, title: { eq: "a", contains: undefined } },
        };
        expect(yield* Schema.encodeEffect(query, strict)(input)).toEqual({
          "filter.title.eq": "a",
        });
      }),
    );

    it.effect.each([
      ["limit", "0"],
      ["limit", "51"],
      ["limit", "1.5"],
      ["limit", ""],
      ["offset", "501"],
      ["sortBy", "unknown"],
      ["sortOrder", "up"],
      ["sorts", "title"],
      ["sorts", "title:asc:desc"],
      ["sorts", "password:asc"],
      ["sorts", "id:asc,title:asc,score:asc,priority:asc,createdAt:asc"],
      ["includeTotal", "maybe"],
      ["filter.status.eq", "archived"],
      ["filter.status.contains", "open"],
      ["filter.score.gte", "NaN"],
      ["filter.score.gte", ""],
      ["filter.featured.eq", "maybe"],
      ["filter.priority.isNull", "maybe"],
      ["filter.createdAt.gt", "yesterday"],
      ["filter.password.eq", "x"],
      ["filter.__proto__.eq", "x"],
      ["filter.toString.eq", "x"],
      ["filter.constructor.eq", "x"],
      ["filter.status", "open"],
      ["status", "open"],
    ])("names the parameter when %s=%s is wrong", ([name, value]) =>
      Effect.gen(function* () {
        expect(yield* reasonFor({ [name]: value })).toContain(name);
      }),
    );

    it.effect("rejects a value list longer than the database query allows", () =>
      Effect.gen(function* () {
        const tooMany = Array.from({ length: 101 }, (_, index) => String(index));
        expect(yield* reasonFor({ "filter.score.in": tooMany })).toContain("filter.score.in");
      }),
    );
  });

  it.effect("rejects a filter named after an inherited object property", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        compileListQuery(
          itemsQuery,
          { filters: Object.fromEntries([["toString", { eq: "x" }]]) },
          pgMapping("t1"),
        ),
      );
      expect(error.code).toBe("INVALID_FILTER");
    }),
  );

  it("selects only the columns a record shows", () => {
    const Item = Schema.Struct({ title: Schema.String, id: Schema.String });
    expect(recordColumns(pgItems, Item)).toEqual({
      id: pgItems.id,
      title: pgItems.title,
    });
    // @ts-expect-error the table has no "votes" column
    recordColumns(pgItems, Schema.Struct({ votes: Schema.Finite }));
  });

  describe("runListQuery", () => {
    interface Asked {
      where: SQL | undefined;
      limit: number;
      offset: number;
    }

    /** A Drizzle select that answers from `rows` and notes what it was asked. */
    const fakeSelect = <Row>(
      rows: ReadonlyArray<Row>,
      asked: Asked,
    ): DrizzleSelectFromChain<Row> => {
      const offsetChain = (offset: number) => {
        asked.offset = offset;
        return Promise.resolve(rows.slice(offset, offset + asked.limit));
      };
      const limitChain = (limit: number) => {
        asked.limit = limit;
        return Object.assign(Promise.resolve(rows.slice(0, limit)), {
          offset: offsetChain,
        });
      };
      const orderChain = () =>
        Object.assign(Promise.resolve(rows), { limit: limitChain });
      const whereChain = (where: SQL | undefined) => {
        asked.where = where;
        return Object.assign(Promise.resolve(rows), {
          orderBy: orderChain,
          limit: limitChain,
        });
      };
      return Object.assign(Promise.resolve(rows), {
        where: whereChain,
        orderBy: orderChain,
      });
    };

    it.effect("reads the SQL dialect from the columns when the caller names none", () =>
      Effect.gen(function* () {
        const input = { filters: { title: { contains: "Alpha" } } };
        const scope = { scopeKey: "t1", where: [] };
        const pg = yield* compileListQuery(itemsQuery, input, {
          columns: getTableColumns(pgItems),
          scope,
        });
        expect(pgDialect.sqlToQuery(present(pg.where)).sql).toBe(
          '"items"."title" ilike $1',
        );
        const sqlite = yield* compileListQuery(itemsQuery, input, {
          columns: getTableColumns(sqliteItems),
          scope,
        });
        expect(sqliteDialect.sqlToQuery(present(sqlite.where)).sql).toBe(
          'lower("items"."title") like ? escape ?',
        );
      }),
    );

    it.effect("asks which column a name is when the table has none by that name", () =>
      Effect.gen(function* () {
        const byOwner = defineListQuery({
          name: "items.by-owner",
          defaultSort: { field: "id", order: "asc" },
          sortable: ["id"],
          filters: { owner: Filter.text() },
        });
        const input = { filters: { owner: { eq: "ada" } } };
        const asked: Asked = { where: undefined, limit: 0, offset: -1 };
        const rows: ReadonlyArray<typeof pgItems.$inferSelect> = [];
        const db: DrizzleListDatabase<typeof pgItems> = {
          select: () => ({ from: () => fakeSelect(rows, asked) }),
          $count: () => Promise.resolve(0),
        };

        yield* runListQuery(db, pgItems, byOwner, input, {
          scopeKey: "t1",
          where: [],
          columns: { owner: pgItems.tenantId },
        });
        expect(pgDialect.sqlToQuery(present(asked.where)).sql).toBe(
          '"items"."tenant_id" = $1',
        );

        const unmapped = yield* Effect.flip(
          runListQuery(
            db,
            pgItems,
            byOwner,
            input,
            // @ts-expect-error nobody said which column "owner" is
            { scopeKey: "t1", where: [] },
          ),
        );
        expect(unmapped.message).toBe(
          'Filter field "owner" is not mapped to a column',
        );
      }),
    );

    it.effect("executes compile + select + finalize + optional count in one runListQuery call", () =>
      Effect.gen(function* () {
        const allRows: ReadonlyArray<typeof pgItems.$inferSelect> = [
          {
            id: "1",
            tenantId: "t1",
            title: "First",
            status: "open",
            score: 10,
            priority: 1,
            featured: true,
            createdAt: new Date("2026-01-03T00:00:00.000Z"),
            updatedMs: 300,
          },
          {
            id: "2",
            tenantId: "t1",
            title: "Second",
            status: "open",
            score: 20,
            priority: 2,
            featured: false,
            createdAt: new Date("2026-01-02T00:00:00.000Z"),
            updatedMs: 200,
          },
          {
            id: "3",
            tenantId: "t1",
            title: "Third",
            status: "open",
            score: 30,
            priority: 3,
            featured: false,
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            updatedMs: 100,
          },
        ];

        const asked: Asked = { where: undefined, limit: 0, offset: -1 };
        let countCalls = 0;

        const fakeDb: DrizzleListDatabase<typeof pgItems> = {
          select: () => ({
            from: () => fakeSelect(allRows, asked),
          }),
          $count: () => {
            countCalls++;
            return Promise.resolve(allRows.length);
          },
        };

        // Without includeTotal
        const page1 = yield* runListQuery(
          fakeDb,
          pgItems,
          itemsQuery,
          { limit: 2, offset: 0 },
          {
            scopeKey: "tenant:t1",
            where: [eq(pgItems.tenantId, "t1")],
          },
        );
        expect(asked.limit).toBe(3);
        expect(asked.offset).toBe(0);
        expect(countCalls).toBe(0);
        expect(page1.items.map((r) => r.id)).toEqual(["1", "2"]);
        expect(page1.hasMore).toBe(true);
        expect(page1.nextCursor).not.toBeNull();
        expect(page1.total).toBeUndefined();

        // With includeTotal: true and custom from projection
        const pageWithTotal = yield* runListQueryFrom(
          fakeDb,
          pgItems,
          itemsQuery,
          { limit: 2, includeTotal: true },
          {
            scopeKey: "tenant:t1",
            where: [eq(pgItems.tenantId, "t1")],
            from: () =>
              fakeSelect(
                allRows.map((r) => ({
                  id: r.id,
                  title: r.title,
                  createdAt: r.createdAt,
                })),
                asked,
              ),
          },
        );
        expect(countCalls).toBe(1);
        expect(pageWithTotal.total).toBe(3);
        expect(pageWithTotal.items).toEqual([
          { id: "1", title: "First", createdAt: allRows[0].createdAt },
          { id: "2", title: "Second", createdAt: allRows[1].createdAt },
        ]);

        // Execution failure wraps cleanly as QueryExecutionError
        const makeFailingChain = (): DrizzleSelectFromChain<
          typeof pgItems.$inferSelect
        > => {
          const empty = Promise.resolve<
            ReadonlyArray<typeof pgItems.$inferSelect>
          >([]);
          const offsetChain = () =>
            Promise.reject<ReadonlyArray<typeof pgItems.$inferSelect>>(
              new Error("connection lost"),
            );
          const limitChain = () =>
            Object.assign(empty, { offset: offsetChain });
          const orderChain = () =>
            Object.assign(empty, { limit: limitChain });
          const whereChain = () =>
            Object.assign(empty, {
              orderBy: orderChain,
              limit: limitChain,
            });
          return Object.assign(empty, {
            where: whereChain,
            orderBy: orderChain,
          });
        };
        const failingDb: DrizzleListDatabase<typeof pgItems> = {
          select: () => ({
            from: () => makeFailingChain(),
          }),
          $count: () => Promise.reject(new Error("connection lost")),
        };
        const execErr = yield* Effect.flip(
          runListQuery(
            failingDb,
            pgItems,
            itemsQuery,
            { limit: 2 },
            { scopeKey: "tenant:t1", where: [eq(pgItems.tenantId, "t1")] },
          ),
        );
        expect(execErr).toBeInstanceOf(QueryExecutionError);
        expect(execErr._tag).toBe("QueryExecutionError");
        expect(execErr.message).toBe("List query execution failed");
        expect(execErr.message).not.toContain("connection lost");
      }),
    );

    it.effect("rejects fractional, unsafe, and int32-overflow numbers on integer/bigint columns in filters, cursors, and key seek", () =>
      Effect.gen(function* () {
        // 1. Filters on PG int32 column (`score`): reject 1.5, 1e30, int32 overflow (2147483648, -2147483649)
        for (const badVal of [1.5, 1e30, 2147483648, -2147483649]) {
          const filterErr = yield* Effect.flip(
            compileListQuery(
              itemsQuery,
              { filters: { score: { eq: badVal } } },
              pgMapping("t1"),
            ),
          );
          expect(filterErr.code).toBe("INVALID_FILTER");
          expect(filterErr.httpApiStatus).toBe(400);

          const inErr = yield* Effect.flip(
            compileListQuery(
              itemsQuery,
              { filters: { score: { in: [1, badVal] } } },
              pgMapping("t1"),
            ),
          );
          expect(inErr.code).toBe("INVALID_FILTER");
        }

        // 2. Cursor values on PG int32 column (`score`): reject 1.5, 1e30, int32 overflow
        const scoreBase = yield* compileListQuery(
          itemsQuery,
          { sortBy: "score", sortOrder: "asc" },
          pgMapping("t1"),
        );
        for (const badVal of [1.5, 1e30, 2147483648]) {
          const badCursor = encodeCursor({
            scopeHash: scoreBase.scopeHash,
            direction: "forward",
            values: [badVal],
            id: "id-1",
          });
          const cursorErr = yield* Effect.flip(
            compileListQuery(
              itemsQuery,
              { sortBy: "score", sortOrder: "asc", cursor: badCursor },
              pgMapping("t1"),
            ),
          );
          expect(cursorErr.code).toBe("INVALID_CURSOR");
          expect(cursorErr.httpApiStatus).toBe(400);
        }

        // 3. Key seek (afterId/beforeId) on integer/bigint ID columns
        const intIdQuery = defineListQuery({
          name: "int.id",
          defaultSort: { field: "id", order: "asc" },
          sortable: ["id"] as const,
          filters: { updatedMs: Filter.number() },
        });
        const intIdMapping = {
          columns: { id: pgItems.score, updatedMs: pgItems.updatedMs },
          scope: { scopeKey: "t1", where: [eq(pgItems.tenantId, "t1")] },
          dialect: "pg" as const,
        };
        for (const badId of ["1.5", "1e30", "2147483648", "-2147483649"]) {
          const seekErr = yield* Effect.flip(
            compileListQuery(
              intIdQuery,
              { sortBy: "id", sortOrder: "asc", afterId: badId },
              intIdMapping,
            ),
          );
          expect(seekErr.code).toBe("INVALID_CURSOR");
        }
        // Valid int32 id works
        const okSeek = yield* compileListQuery(
          intIdQuery,
          { sortBy: "id", sortOrder: "asc", afterId: "2147483647" },
          intIdMapping,
        );
        expect(okSeek.where).toBeDefined();

        // 4. int53 column (`updatedMs` bigint mode:number) allows safe integers > int32, rejects 1.5 and 1e30
        const okBig = yield* compileListQuery(
          intIdQuery,
          { filters: { updatedMs: { gte: 1700000000000 } } },
          intIdMapping,
        );
        expect(okBig.where).toBeDefined();
        for (const badBig of [1.5, 1e30]) {
          const bigErr = yield* Effect.flip(
            compileListQuery(
              intIdQuery,
              { filters: { updatedMs: { gte: badBig } } },
              intIdMapping,
            ),
          );
          expect(bigErr.code).toBe("INVALID_FILTER");
        }
      }),
    );
  });
});

it("reads every page of a list, from the first to the one without a next cursor", async () => {
  const pages = [
    { items: [1, 2], nextCursor: "second" },
    { items: [3, 4], nextCursor: "third" },
    { items: [5], nextCursor: null },
  ];
  const asked: { limit: number; cursor?: string }[] = [];
  const rows = await Effect.runPromise(
    readEveryPage((paging) => {
      asked.push(paging);
      return Effect.succeed(pages[asked.length - 1]);
    }),
  );
  expect(rows).toEqual([1, 2, 3, 4, 5]);
  expect(asked).toEqual([
    { limit: 100 },
    { limit: 100, cursor: "second" },
    { limit: 100, cursor: "third" },
  ]);
});
