import { Effect, Schema, SchemaTransformation, Struct } from "effect";
import { fromQueryFields, QueryFields, toQueryFields } from "./query-string";

/** Rows on a page when the caller does not say how many. */
export const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
/** What one request may hold, all its filters together. */
const MAX_FILTER_VALUES = 50;

const SortOrder = Schema.Literals(["asc", "desc"]);

const oneOf = <Value extends Schema.Constraint>(value: Value) =>
  Schema.optional(
    Schema.NonEmptyArray(value).check(Schema.isMaxLength(MAX_FILTER_VALUES)),
  );

/** What a caller may ask of a column. An operation means the same for every kind of column. */
export const Filter = {
  text: Schema.Struct({
    eq: Schema.optional(Schema.String),
    in: oneOf(Schema.String),
    contains: Schema.optional(Schema.String),
    startsWith: Schema.optional(Schema.String),
  }),
  /** Whole numbers, such as an amount or a time in milliseconds. */
  integer: Schema.Struct({
    eq: Schema.optional(Schema.Int),
    in: oneOf(Schema.Int),
    gt: Schema.optional(Schema.Int),
    gte: Schema.optional(Schema.Int),
    lt: Schema.optional(Schema.Int),
    lte: Schema.optional(Schema.Int),
  }),
  boolean: Schema.Struct({ eq: Schema.optional(Schema.Boolean) }),
  /** For a column that can be empty: `isNull: true` finds the rows without a value. */
  nullable: Schema.Struct({ isNull: Schema.optional(Schema.Boolean) }),
  enum: <const Values extends readonly [string, ...string[]]>(values: Values) =>
    Schema.Struct({
      eq: Schema.optional(Schema.Literals(values)),
      in: oneOf(Schema.Literals(values)),
    }),
};

type FilterSchema =
  | (typeof Filter)["text" | "integer" | "boolean" | "nullable"]
  | ReturnType<typeof Filter.enum<readonly [string, ...string[]]>>;

/** The columns of a list that callers may filter by. */
export type ListFilters = Readonly<Record<string, FilterSchema>>;

const fewEnoughValues = Schema.makeFilter((filters: QueryFields) => {
  const values = Object.values(toQueryFields({ filters })).flat();
  return (
    values.filter((value) => value !== undefined).length <= MAX_FILTER_VALUES ||
    `Expected at most ${MAX_FILTER_VALUES} filter values, all filters together`
  );
});

export interface ListQueryDefinition<SortKey extends string, Filters extends ListFilters> {
  readonly defaultSort: {
    readonly field: SortKey;
    readonly order: typeof SortOrder.Type;
  };
  readonly filters: Filters;
  readonly InputSchema: Schema.Struct<{
    readonly limit: Schema.optional<Schema.Int>;
    readonly cursor: Schema.optional<Schema.String>;
    readonly sortBy: Schema.optional<Schema.Literals<ReadonlyArray<SortKey>>>;
    readonly sortOrder: Schema.optional<typeof SortOrder>;
    readonly filters: Schema.optional<
      Schema.Struct<{ readonly [Name in keyof Filters]: Schema.optional<Filters[Name]> }>
    >;
    readonly includeTotal: Schema.optional<Schema.Boolean>;
  }>;
  /** The same input as query string fields, such as `limit=5&filter.status.eq=open`. */
  readonly QuerySchema: Schema.Codec<
    ListQueryDefinition<SortKey, Filters>["InputSchema"]["Type"],
    QueryFields
  >;
}

/** What a caller sends to a list: `ListQueryInput<typeof NoteListQuery>`. */
export type ListQueryInput<
  Definition extends { readonly InputSchema: Schema.Constraint },
> = Definition["InputSchema"]["Type"];

/** Says how callers may sort and filter a list. The names are those of the table's columns. */
export const defineListQuery = <
  const SortKey extends string,
  Filters extends ListFilters = Readonly<Record<never, never>>,
>({
  defaultSort,
  sortable,
  filters,
}: {
  readonly defaultSort: ListQueryDefinition<NoInfer<SortKey>, Filters>["defaultSort"];
  readonly sortable: ReadonlyArray<SortKey>;
  readonly filters: Filters;
}): ListQueryDefinition<SortKey, Filters> => {
  const paging = {
    limit: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_LIMIT })),
    ),
    cursor: Schema.optional(Schema.String),
    sortBy: Schema.optional(Schema.Literals(sortable)),
    sortOrder: Schema.optional(SortOrder),
    includeTotal: Schema.optional(Schema.Boolean),
  };
  const InputSchema = Schema.Struct({
    ...paging,
    filters: Schema.optional(
      Schema.Struct(Struct.map(filters, Schema.optional)).check(fewEnoughValues),
    ),
  });
  const QuerySchema = Schema.Struct({
    ...paging,
    ...Object.fromEntries(
      Object.entries(filters).flatMap(([name, { fields }]) =>
        Object.entries(fields).map(([operation, operand]) => [
          `filter.${name}.${operation}`,
          operand,
        ]),
      ),
    ),
  }).pipe(
    Schema.decodeTo(
      QueryFields,
      SchemaTransformation.transform({ decode: fromQueryFields, encode: toQueryFields }),
    ),
    Schema.decodeTo(InputSchema),
  );
  return { defaultSort, filters, InputSchema, QuerySchema };
};

/** One page of a list. A cursor is null when there is no page on that side. */
export interface ListPage<Item> {
  readonly items: ReadonlyArray<Item>;
  readonly nextCursor: string | null;
  readonly prevCursor: string | null;
  /** How many rows match in all, when the caller asked with `includeTotal`. */
  readonly total?: number;
}

export const makePageSchema = <Item extends Schema.Constraint>(item: Item) =>
  Schema.Struct({
    items: Schema.Array(item),
    nextCursor: Schema.NullOr(Schema.String),
    prevCursor: Schema.NullOr(Schema.String),
    total: Schema.optionalKey(Schema.Int),
  });

/** Reads a list from its first page to its last, for the few places that need every row. */
export const readEveryPage = <Item, E, R>(
  readPage: (paging: {
    readonly limit: number;
    readonly cursor?: string;
  }) => Effect.Effect<Pick<ListPage<Item>, "items" | "nextCursor">, E, R>,
): Effect.Effect<ReadonlyArray<Item>, E, R> =>
  Effect.gen(function* () {
    const paging = { limit: MAX_LIMIT };
    let page = yield* readPage(paging);
    const items = [...page.items];
    while (page.nextCursor !== null) {
      page = yield* readPage({ ...paging, cursor: page.nextCursor });
      items.push(...page.items);
    }
    return items;
  });
