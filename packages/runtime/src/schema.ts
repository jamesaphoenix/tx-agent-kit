import {
  bigint,
  boolean,
  timestamp,
  text as pgText,
  jsonb,
  type PgTextConfig,
  type PgBooleanBuilder,
  type PgTimestampBuilder,
  type PgBigInt53Builder,
  type PgJsonbBuilder,
  type PgTextBuilder,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export {
  pgTable as table,
  index,
  uniqueIndex,
  primaryKey,
  check,
} from "drizzle-orm/pg-core";

export const currentTimestamp = sql`now()`;

export function integer(
  name: string,
  options: { mode: "boolean" },
): PgBooleanBuilder;
export function integer(
  name: string,
  options: { mode: "timestamp_ms" },
): PgTimestampBuilder;
export function integer(name: string): PgBigInt53Builder;
export function integer(
  name: string,
  options?: { mode: "boolean" | "timestamp_ms" },
) {
  if (options?.mode === "boolean") return boolean(name);
  if (options?.mode === "timestamp_ms")
    return timestamp(name, { mode: "date", withTimezone: true, precision: 3 });
  return bigint(name, { mode: "number" });
}

type Writable<T> = { -readonly [K in keyof T]: T[K] };

export function text(name: string, options: { mode: "json" }): PgJsonbBuilder;
export function text<U extends string, E extends Readonly<[U, ...U[]]>>(
  name: string,
  options: PgTextConfig<E | Writable<E>>,
): PgTextBuilder<Writable<E>>;
export function text(name: string): PgTextBuilder;
export function text<U extends string, E extends Readonly<[U, ...U[]]>>(
  name: string,
  options?: { mode: "json" } | PgTextConfig<E | Writable<E>>,
) {
  if (options && "mode" in options) return jsonb(name);
  return options ? pgText(name, options) : pgText(name);
}
