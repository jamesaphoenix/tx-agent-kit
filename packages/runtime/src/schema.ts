import { sql } from "drizzle-orm";
import { bigint, timestamp } from "drizzle-orm/pg-core";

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
