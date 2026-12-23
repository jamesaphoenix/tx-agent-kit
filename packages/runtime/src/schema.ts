import { sql } from "drizzle-orm";
import {
  bigint,
  pgPolicy,
  pgTable,
  timestamp,
  type AnyPgColumnBuilder,
  type PgBuildExtraConfigColumns,
  type PgTableExtraConfigValue,
} from "drizzle-orm/pg-core";

export {
  pgTable as table,
  text,
  boolean,
  jsonb as json,
  index,
  uniqueIndex,
  primaryKey,
  check,
  getTableConfig,
} from "drizzle-orm/pg-core";

export const currentTimestamp = sql`now()`;

/** A whole number, wide enough for any safe JavaScript integer. */
export const integer = (name: string) => bigint(name, { mode: "number" });

/** A `Date` with millisecond precision. */
export const timestampMs = (name: string) =>
  timestamp(name, { mode: "date", withTimezone: true, precision: 3 });

/**
 * A table of the tenant shards. Services reach it through `Database`, for which Postgres shows and
 * writes only the rows of the current organization.
 */
export const tenantTable = <
  Name extends string,
  Columns extends Record<string, AnyPgColumnBuilder> & {
    tenantId: AnyPgColumnBuilder;
  },
>(
  name: Name,
  columns: Columns,
  extras: (
    table: PgBuildExtraConfigColumns<Columns>,
  ) => PgTableExtraConfigValue[] = () => [],
) =>
  pgTable(name, columns, (table) => [
    ...extras(table),
    pgPolicy("tenant_isolation", {
      using: sql`tenant_id = current_setting('app.tenant_id')`,
    }),
  ]);
