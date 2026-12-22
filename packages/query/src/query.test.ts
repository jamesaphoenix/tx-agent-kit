import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assert, describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { eq } from "drizzle-orm";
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
  scopeHash,
  type ListPage,
  type ListQueryInput,
} from "./index";
import {
  compileListQuery,
  defineTableListQuery,
  escapeLikePattern,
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
    status: Filter.enum(["open", "in_progress", "done"] as const),
    createdAt: Filter.date(),
    updatedMs: Filter.date(),
  },
});

const pgDialect = new PgDialect();
const sqliteDialect = new SQLiteDialect();

const pgMapping = (tenantId: string) => ({
  idColumn: pgItems.id,
  sortColumns: {
    createdAt: pgItems.createdAt,
    score: pgItems.score,
    priority: pgItems.priority,
    title: pgItems.title,
    id: pgItems.id,
  },
  filterColumns: {
    title: pgItems.title,
    score: pgItems.score,
    featured: pgItems.featured,
    status: pgItems.status,
    createdAt: pgItems.createdAt,
    updatedMs: pgItems.updatedMs,
  },
  scope: {
    scopeKey: tenantId,
    where: [eq(pgItems.tenantId, tenantId)],
  },
  dialect: "pg" as const,
});

const sqliteMapping = (tenantId: string) => ({
  idColumn: sqliteItems.id,
  sortColumns: {
    createdAt: sqliteItems.createdAt,
    score: sqliteItems.score,
    priority: sqliteItems.priority,
    title: sqliteItems.title,
    id: sqliteItems.id,
  },
  filterColumns: {
    title: sqliteItems.title,
    score: sqliteItems.score,
    featured: sqliteItems.featured,
    status: sqliteItems.status,
    createdAt: sqliteItems.createdAt,
    updatedMs: sqliteItems.updatedMs,
  },
  scope: {
    scopeKey: tenantId,
    where: [eq(sqliteItems.tenantId, tenantId)],
  },
  dialect: "sqlite" as const,
});

describe("@tx-agent-kit/query", () => {
  describe("browser safety and error contract", () => {
    it("has zero node:*, Buffer, or database driver usage across @tx-agent-kit/query sources", () => {
      for (const browserFile of ["core.ts", "index.ts"]) {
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

    it.effect("compiles all 5 filter kinds for Postgres with mandatory tenant scope first", () =>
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

  describe("URL search params round-trip and Effect schemas", () => {
    it.effect("round-trips complex query input through toSearchParams and fromSearchParams", () =>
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
            status: { eq: "open", in: ["open", "done"] },
            createdAt: { gt: "2026-01-01T00:00:00.000Z" },
          },
        };

        const params = itemsQuery.toSearchParams(input);
        const parsedFromParams = yield* itemsQuery.fromSearchParams(params);
        expect(parsedFromParams).toEqual(input);

        const parsedFromString = yield* itemsQuery.fromSearchParams(
          `?${params.toString()}`,
        );
        expect(parsedFromString).toEqual(input);
      }),
    );

    it.effect("rejects malformed URL search params with typed QueryError", () =>
      Effect.gen(function* () {
        const badSort = yield* Effect.flip(
          itemsQuery.fromSearchParams("sortBy=unknown"),
        );
        expect(badSort.code).toBe("INVALID_SORT");

        const badEnum = yield* Effect.flip(
          itemsQuery.fromSearchParams("filter.status.eq=archived"),
        );
        expect(badEnum.code).toBe("INVALID_FILTER");

        const badNumber = yield* Effect.flip(
          itemsQuery.fromSearchParams("filter.score.gte=NaN"),
        );
        expect(badNumber.code).toBe("INVALID_FILTER");

        const badOffset = yield* Effect.flip(
          itemsQuery.fromSearchParams("offset=99999"),
        );
        expect(badOffset.code).toBe("OFFSET_TOO_LARGE");

        const conflict = yield* Effect.flip(
          itemsQuery.fromSearchParams("cursor=abc&offset=10"),
        );
        expect(conflict.code).toBe("CONFLICTING_PAGINATION");

        // Prototype-chain filter names must be rejected cleanly with INVALID_FILTER
        for (const protoField of ["__proto__", "toString", "constructor", "valueOf"]) {
          const protoErr = yield* Effect.flip(
            itemsQuery.fromSearchParams(`filter.${protoField}.eq=1`),
          );
          expect(protoErr.code).toBe("INVALID_FILTER");
        }

        const compiledProtoErr = yield* Effect.flip(
          compileListQuery(
            itemsQuery,
            {
              filters: Object.fromEntries([["toString", { eq: "x" }]]),
            },
            pgMapping("t1"),
          ),
        );
        expect(compiledProtoErr.code).toBe("INVALID_FILTER");
      }),
    );

    it("provides defaultInput(), InputSchema, and PageSchema", () => {
      expect(itemsQuery.defaultInput()).toEqual({
        limit: 20,
        sortBy: "createdAt",
        sortOrder: "desc",
      });

      const decodedInput = Schema.decodeUnknownSync(itemsQuery.InputSchema)({
        limit: 10,
        sortBy: "title",
        sortOrder: "asc",
        filters: {
          status: { eq: "done" },
          score: { gte: 1 },
        },
      });
      expect(decodedInput.limit).toBe(10);
      expect(decodedInput.filters?.status?.eq).toBe("done");

      const itemSchema = Schema.Struct({ id: Schema.String, title: Schema.String });
      const pageSchema = itemsQuery.PageSchema(itemSchema);
      const decodedPage = Schema.decodeUnknownSync(pageSchema)({
        items: [{ id: "1", title: "First" }],
        nextCursor: "tok",
        prevCursor: null,
        hasMore: true,
        total: 42,
        limit: 10,
      });
      expect(decodedPage.items).toHaveLength(1);
      expect(decodedPage.total).toBe(42);
    });
  });

  describe("single-layer defineTableListQuery and runListQuery", () => {
    const pgTableQuery = defineTableListQuery(pgItems, {
      name: "items.table",
      defaultLimit: 20,
      maxLimit: 50,
      maxOffset: 500,
      id: pgItems.id,
      defaultSort: { field: "createdAt", order: "desc" },
      sortable: {
        createdAt: pgItems.createdAt,
        score: pgItems.score,
        title: pgItems.title,
      },
      filters: {
        status: {
          column: pgItems.status,
          filter: Filter.enum(["open", "in_progress", "done"]),
        },
        title: {
          column: pgItems.title,
          filter: Filter.text(),
        },
      },
    });

    const sqliteTableQuery = defineTableListQuery(sqliteItems, {
      name: "items.sqlite",
      id: sqliteItems.id,
      defaultSort: { field: "score", order: "asc" },
      sortable: {
        score: sqliteItems.score,
        title: sqliteItems.title,
      },
      filters: {
        title: { column: sqliteItems.title, filter: Filter.text() },
      },
    });

    it("exposes the full browser-safe surface and infers dialect from Drizzle columns", () => {
      expect(pgTableQuery.name).toBe("items.table");
      expect(pgTableQuery.defaultLimit).toBe(20);
      expect(pgTableQuery.maxLimit).toBe(50);
      expect(pgTableQuery.maxOffset).toBe(500);
      expect(pgTableQuery.sortable).toEqual(["createdAt", "score", "title"]);
      expect(pgTableQuery.defaultInput()).toEqual({
        limit: 20,
        sortBy: "createdAt",
        sortOrder: "desc",
      });
      expect(pgTableQuery.table).toBe(pgItems);
      expect(pgTableQuery.idColumn).toBe(pgItems.id);

      const params = pgTableQuery.toSearchParams({
        limit: 5,
        sortBy: "score",
        sortOrder: "asc",
        filters: { status: { eq: "open" }, title: { contains: "abc" } },
      });
      expect(params.get("filter.status.eq")).toBe("open");
      expect(params.get("filter.title.contains")).toBe("abc");
    });

    it.effect("compiles directly via query.compile(input, scope) with auto-inferred pg and sqlite dialects", () =>
      Effect.gen(function* () {
        const compiledPg = yield* pgTableQuery.compile(
          {
            limit: 10,
            filters: { title: { contains: "50%_off" }, status: { eq: "open" } },
          },
          {
            scopeKey: "tenant:t1",
            where: [eq(pgItems.tenantId, "t1")],
          },
        );
        const pgSql = pgDialect.sqlToQuery(present(compiledPg.where));
        expect(pgSql.sql).toContain('"items"."tenant_id" = $1');
        expect(pgSql.sql).toContain('"items"."title" ilike');
        expect(compiledPg.countWhere).toBeDefined();

        const compiledSq = yield* sqliteTableQuery.compile(
          { filters: { title: { contains: "Alpha" } } },
          {
            scopeKey: "tenant:t1",
            where: [eq(sqliteItems.tenantId, "t1")],
          },
        );
        const sqSql = sqliteDialect.sqlToQuery(present(compiledSq.where));
        expect(sqSql.sql).toContain('lower("items"."title") like ? escape ?');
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

        let capturedLimit = 0;
        let capturedOffset = -1;
        let countCalls = 0;

        const makeChain = <Row>(
          rows: ReadonlyArray<Row>,
        ): DrizzleSelectFromChain<Row> => {
          const offsetChain = (offsetVal: number) => {
            capturedOffset = offsetVal;
            return Promise.resolve(rows.slice(offsetVal, offsetVal + capturedLimit));
          };
          const limitChain = (limitVal: number) => {
            capturedLimit = limitVal;
            return Object.assign(Promise.resolve(rows.slice(0, limitVal)), {
              offset: offsetChain,
            });
          };
          const orderChain = () =>
            Object.assign(Promise.resolve(rows), { limit: limitChain });
          const whereChain = () =>
            Object.assign(Promise.resolve(rows), {
              orderBy: orderChain,
              limit: limitChain,
            });
          return Object.assign(Promise.resolve(rows), {
            where: whereChain,
            orderBy: orderChain,
          });
        };

        const fakeDb: DrizzleListDatabase<typeof pgItems> = {
          select: () => ({
            from: () => makeChain(allRows),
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
          pgTableQuery,
          { limit: 2, offset: 0 },
          {
            scopeKey: "tenant:t1",
            where: [eq(pgItems.tenantId, "t1")],
          },
        );
        expect(capturedLimit).toBe(3);
        expect(capturedOffset).toBe(0);
        expect(countCalls).toBe(0);
        expect(page1.items.map((r) => r.id)).toEqual(["1", "2"]);
        expect(page1.hasMore).toBe(true);
        expect(page1.nextCursor).not.toBeNull();
        expect(page1.total).toBeUndefined();

        // With includeTotal: true and custom from projection
        const pageWithTotal = yield* runListQueryFrom(
          fakeDb,
          pgItems,
          pgTableQuery,
          { limit: 2, includeTotal: true },
          {
            scopeKey: "tenant:t1",
            where: [eq(pgItems.tenantId, "t1")],
            from: () =>
              makeChain(
                allRows.map((r) => ({
                  id: r.id,
                  title: r.title,
                  createdAt: r.createdAt,
                })),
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
            pgTableQuery,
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
          idColumn: pgItems.score,
          sortColumns: { id: pgItems.score },
          filterColumns: { updatedMs: pgItems.updatedMs },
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
