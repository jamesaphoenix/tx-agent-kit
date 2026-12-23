import { expect, it } from "vitest";
import {
  getTableConfig,
  index,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";
import {
  getTableConfig as getSqliteTableConfig,
  index as sqliteIndex,
  sqliteTable,
  text as sqliteText,
} from "drizzle-orm/sqlite-core";
import { controlSchema, tenantSchema } from "@tx-agent-kit/db";
import { checkTenantColumns, checkTenantIndexes } from "./tenant-columns";

const { user } = controlSchema;
const { creditAccounts } = tenantSchema;

it("requires a non-null tenantId column in every registered tenant table", () => {
  expect(checkTenantColumns({ credits: { creditAccounts } })).toEqual([]);
  expect(checkTenantColumns({ credits: { creditAccounts, user } })).toEqual([
    "credits.user: tenantId is missing",
  ]);
});

it("rejects a nullable tenantId column in pg and sqlite tenant tables", () => {
  const nullablePg = pgTable("nullable_pg_items", {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id"),
  });
  const nullableSqlite = sqliteTable("nullable_sqlite_items", {
    id: sqliteText("id").primaryKey(),
    tenantId: sqliteText("tenant_id"),
  });
  const nonNullPg = pgTable("valid_pg_items", {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
  });

  expect(
    checkTenantColumns({
      demo: { nullablePg, nullableSqlite, nonNullPg },
    }),
  ).toEqual([
    "demo.nullable_pg_items: tenantId must be NOT NULL",
    "demo.nullable_sqlite_items: tenantId must be NOT NULL",
  ]);
});

it("asks for an index that starts with tenantId in pg and sqlite tables", () => {
  const id = text("id").primaryKey();
  const tenantId = text("tenant_id").notNull();
  const status = text("status").notNull();
  const onlyId = pgTable("only_id", { id, tenantId });
  const wrongOrder = pgTable("wrong_order", { id, tenantId, status }, (t) => [
    index("wrong_order_idx").on(t.status, t.tenantId),
  ]);
  const onlyIdSqlite = sqliteTable("only_id_sqlite", {
    id: sqliteText("id").primaryKey(),
    tenantId: sqliteText("tenant_id").notNull(),
  });
  const indexedSqlite = sqliteTable(
    "indexed_sqlite",
    {
      id: sqliteText("id").primaryKey(),
      tenantId: sqliteText("tenant_id").notNull(),
    },
    (t) => [sqliteIndex("indexed_sqlite_idx").on(t.tenantId)],
  );
  const fine = [
    pgTable("no_tenant", { id }),
    pgTable("one_per_tenant", { tenantId: text("tenant_id").primaryKey() }),
    pgTable("composite_key", { id: text("id"), tenantId }, (t) => [
      primaryKey({ columns: [t.tenantId, t.id] }),
    ]),
    pgTable("indexed", { id, tenantId, status }, (t) => [
      index("indexed_idx").on(t.tenantId, t.status),
    ]),
  ];

  const failures = checkTenantIndexes([
    ...[onlyId, wrongOrder, ...fine].map((table) => getTableConfig(table)),
    ...[onlyIdSqlite, indexedSqlite].map((table) => getSqliteTableConfig(table)),
  ]);
  expect(failures.map((failure) => failure.split(":")[0])).toEqual([
    "only_id",
    "wrong_order",
    "only_id_sqlite",
  ]);
});
