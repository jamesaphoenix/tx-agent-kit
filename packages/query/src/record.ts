import { Struct, type Schema } from "effect";

/** Asks about every column that is in neither list, so the type error names it. */
type Undecided<Column extends string> = {
  readonly [Name in Column as `Is "${Name}" public or private?`]: never;
};

/**
 * The part of a table row the API may show. Types, nullability and enums come from the table; only
 * the choice of public columns is written here. A column in neither list does not compile, so a new
 * one cannot reach a response, or be forgotten, by accident.
 */
export const publicRecord = <
  Fields extends Schema.Struct.Fields,
  const Public extends ReadonlyArray<keyof Fields & string>,
  const Private extends ReadonlyArray<
    Exclude<keyof Fields & string, Public[number]>
  >,
>(
  row: Schema.Struct<Fields>,
  columns: { readonly public: Public; readonly private: Private } & Undecided<
    Exclude<keyof Fields & string, Public[number] | Private[number]>
  >,
) => row.mapFields(Struct.pick(columns.public));
