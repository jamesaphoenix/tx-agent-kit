import { expect, it } from "vitest";
import { pgTable, text } from "drizzle-orm/pg-core";
import { sqliteTable, text as sqliteText } from "drizzle-orm/sqlite-core";
import { controlSchema, tenantSchema } from "@tx-agent-kit/db";
import { checkTenantColumns } from "./tenant-columns";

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
