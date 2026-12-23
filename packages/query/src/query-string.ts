import { Schema } from "effect";
import { isReadonlyArray } from "./narrow";

/** Fields by name, either as JSON or as a query string holds them. One left out may be undefined. */
export interface QueryFields {
  readonly [name: string]: Schema.Json | QueryFields | undefined;
}
export const QueryFields: Schema.Codec<QueryFields> = Schema.Record(
  Schema.String,
  Schema.UndefinedOr(Schema.Union([Schema.Json, Schema.suspend(() => QueryFields)])),
);

const entriesOf = (value: QueryFields[string]) =>
  typeof value === "object" && value !== null && !isReadonlyArray(value)
    ? Object.entries(value)
    : [];

/**
 * A list input as query string fields: `filters` becomes `filter.<field>.<operation>`. Everything
 * else keeps its name and value.
 */
export const toQueryFields = ({ filters, ...input }: QueryFields): QueryFields => {
  const fields: Record<string, QueryFields[string]> = { ...input };
  for (const [name, operations] of entriesOf(filters)) {
    for (const [operation, operand] of entriesOf(operations)) {
      fields[`filter.${name}.${operation}`] = operand;
    }
  }
  return fields;
};

const FILTER_FIELD = /^filter\.([^.]+)\.([^.]+)$/;

/** Undoes `toQueryFields`. The caller checks the result, such as whether a filter exists. */
export const fromQueryFields = (fields: QueryFields): QueryFields => {
  const input: Record<string, QueryFields[string]> = {};
  const filters: Record<string, QueryFields> = {};
  for (const [field, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const [, name, operation] = FILTER_FIELD.exec(field) ?? [];
    if (name !== undefined && operation !== undefined) {
      filters[name] = { ...filters[name], [operation]: value };
    } else {
      input[field] = value;
    }
  }
  return Object.keys(filters).length > 0 ? { ...input, filters } : input;
};
