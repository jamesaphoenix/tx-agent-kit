import {
  DEFAULT_LIMIT,
  type ListFilters,
  type ListPage,
  type ListQueryDefinition,
} from "@tx-agent-kit/query";
import {
  and,
  asc,
  desc,
  eq,
  getColumnTable,
  getTableColumns,
  getTableName,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
  type AnyColumn,
  type SQL,
  type SQLWrapper,
  type Table,
} from "drizzle-orm";
import { Effect, Hash, Schema, SchemaTransformation, Struct } from "effect";
import { attempt } from "./attempt";
import { failure, type DomainError } from "./errors";

/** The columns a record shows, so that a select never loads the private ones. */
export const recordColumns = <
  TTable extends Table,
  Name extends keyof TTable["_"]["columns"] & string,
>(
  table: TTable,
  record: Schema.Struct<Readonly<Record<Name, Schema.Top>>>,
) => Struct.pick(getTableColumns(table), Struct.keys(record.fields));

/** What a list can be sorted by. A date is written as `{ "time": ... }`, so it comes back as a date. */
const SortValue = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
  Schema.Null,
  Schema.Struct({ time: Schema.Finite }).pipe(
    Schema.decodeTo(
      Schema.Date,
      SchemaTransformation.transform({
        decode: ({ time }) => new Date(time),
        encode: (date) => ({ time: date.getTime() }),
      }),
    ),
  ),
]);

/**
 * A page starts after the row with this id and value, or ends before it when read backwards. With
 * `including`, the row itself is part of the page.
 */
const Place = Schema.Struct({
  value: SortValue,
  id: Schema.String,
  backward: Schema.Boolean,
  including: Schema.Boolean,
});

const Cursor = Schema.StringFromBase64Url.pipe(
  Schema.decodeTo(
    Schema.fromJsonString(
      // The seal tells whether a cursor belongs to this list, of this organization or parent, in
      // this order, with these filters.
      Schema.Struct({ ...Place.fields, seal: Schema.Int }),
    ),
  ),
);

type ListRow<Name extends string> = { readonly id: string } & Readonly<
  Record<Name, typeof SortValue.Type>
>;

interface ListSelect<Row> {
  readonly where: (condition: SQL | undefined) => {
    readonly orderBy: (...order: Array<SQL>) => {
      readonly limit: (count: number) => PromiseLike<ReadonlyArray<Row>>;
    };
    readonly as: (alias: string) => SQLWrapper;
  };
}

interface CountDatabase {
  readonly $count: (rows: SQLWrapper) => PromiseLike<number>;
}

interface ListDatabase<TTable, Row> extends CountDatabase {
  readonly select: () => { readonly from: (table: TTable) => ListSelect<Row> };
}

interface FilterOperations {
  readonly eq?: string | number | boolean | undefined;
  readonly in?: ReadonlyArray<string | number> | undefined;
  readonly gt?: number | undefined;
  readonly gte?: number | undefined;
  readonly lt?: number | undefined;
  readonly lte?: number | undefined;
  readonly contains?: string | undefined;
  readonly startsWith?: string | undefined;
  readonly isNull?: boolean | undefined;
}

interface ListInput<SortKey extends string> {
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  readonly sortBy?: SortKey | undefined;
  readonly sortOrder?: "asc" | "desc" | undefined;
  readonly filters?: Readonly<Record<string, FilterOperations | undefined>> | undefined;
  readonly includeTotal?: boolean | undefined;
}

/** The condition for an operand, when the caller gave one. */
const given = <Operand>(
  operand: Operand | undefined,
  condition: (operand: Operand) => SQL | undefined,
) => (operand === undefined ? undefined : condition(operand));

/** Where a text starts in a column: 1 for its first character, 0 for nowhere. Ignores case. */
const positionOf = (column: AnyColumn, text: string) =>
  sql`strpos(lower(${column}), lower(${text}))`;

const matches = (column: AnyColumn, filter: FilterOperations) =>
  and(
    given(filter.eq, (value) => eq(column, value)),
    given(filter.in, (values) => inArray(column, [...values])),
    given(filter.gt, (value) => gt(column, value)),
    given(filter.gte, (value) => gte(column, value)),
    given(filter.lt, (value) => lt(column, value)),
    given(filter.lte, (value) => lte(column, value)),
    given(filter.contains, (text) => gt(positionOf(column, text), 0)),
    given(filter.startsWith, (text) => eq(positionOf(column, text), 1)),
    given(filter.isNull, (empty) => (empty ? isNull(column) : isNotNull(column))),
  );

const decodeListCursor = (
  cursor: string | undefined,
  sealOf: (place: typeof Place.Type) => number,
) =>
  cursor === undefined
    ? Effect.undefined
    : Schema.decodeEffect(Cursor)(cursor).pipe(
        Effect.filterOrFail(({ seal, ...place }) => seal === sealOf(place)),
        Effect.mapError((error) =>
          failure(
            "invalid",
            "Cursor belongs to another list, sort order or filter. Ask for the first page again.",
            error,
          ),
        ),
      );

// Rows without a value come last, and ids decide between rows with the same value.
const orderedColumn = (by: AnyColumn, falling: boolean, backward: boolean) => {
  const direction = falling ? desc(by) : asc(by);
  if (by.notNull) return direction;
  return backward ? sql`${direction} nulls first` : sql`${direction} nulls last`;
};

const beyondCursor = (
  idColumn: AnyColumn,
  column: AnyColumn,
  place: typeof Place.Type,
  direction: { readonly falling: boolean; readonly backward: boolean },
) => {
  const [past, upTo] = direction.falling ? [lt, lte] : [gt, gte];
  const laterId = (place.including ? upTo : past)(idColumn, place.id);
  if (place.value === null) {
    return direction.backward
      ? or(isNotNull(column), laterId)
      : and(isNull(column), laterId);
  }
  const later = and(upTo(column, place.value), or(past(column, place.value), laterId));
  return direction.backward || column.notNull ? later : or(later, isNull(column));
};

/**
 * One page of a list, from a select that joins tables or chooses columns. `where` says which rows
 * this caller may see; the caller's own filters come on top of it.
 */
export const runListQueryFrom = <
  SortKey extends string,
  Filters extends ListFilters,
  Row extends ListRow<SortKey>,
>(
  db: CountDatabase,
  { defaultSort }: ListQueryDefinition<SortKey, Filters>,
  input: ListInput<NoInfer<SortKey>>,
  {
    columns,
    from,
    where,
  }: {
    /** The column behind each name the list sorts or filters by. */
    readonly columns: Readonly<
      Record<NoInfer<SortKey> | (keyof NoInfer<Filters> & string) | "id", AnyColumn>
    >;
    readonly from: () => ListSelect<Row>;
    readonly where: SQL | undefined;
  },
): Effect.Effect<ListPage<Row>, DomainError> =>
  Effect.gen(function* () {
    const {
      limit = DEFAULT_LIMIT,
      sortBy = defaultSort.field,
      sortOrder = defaultSort.order,
      filters = {},
    } = input;
    const byName: Readonly<Record<string, AnyColumn>> = columns;
    const column = columns[sortBy];

    // `where` names the organization or parent. As text and values it is the same in every request.
    const scope = where?.toQuery({ escapeName: String, escapeParam: String, escapeString: String });
    const sealOf = (place: typeof Place.Type) =>
      Hash.hash([getTableName(getColumnTable(columns.id)), scope, sortBy, sortOrder, filters, place]);
    const start = yield* decodeListCursor(input.cursor, sealOf);
    const backward = start?.backward ?? false;
    const falling = (sortOrder === "desc") !== backward;

    const matching = and(
      where,
      ...Object.entries(filters).map(([name, filter]) =>
        given(filter, (operations) => matches(byName[name], operations)),
      ),
    );
    const { rows, total } = yield* Effect.all(
      {
        rows: attempt(() =>
          from()
            .where(
              and(
                matching,
                given(start, (place) =>
                  beyondCursor(columns.id, column, place, { falling, backward }),
                ),
              ),
            )
            .orderBy(
              orderedColumn(column, falling, backward),
              orderedColumn(columns.id, falling, backward),
            )
            .limit(limit + 1),
        ),
        total: input.includeTotal
          ? attempt(() => db.$count(from().where(matching).as("matching")))
          : Effect.undefined,
      },
      { concurrency: 2 },
    );

    const more = rows.length > limit;
    const items = rows.slice(0, limit);
    if (backward) items.reverse();

    /** An empty page leads back to the row that it started from. */
    const cursorAt = (row: Row | undefined, towardsStart: boolean) => {
      const including = row === undefined;
      const at = including ? start : { value: row[sortBy], id: row.id };
      if (at === undefined) return null;
      const place = { value: at.value, id: at.id, backward: towardsStart, including };
      return Schema.encodeSync(Cursor)({ ...place, seal: sealOf(place) });
    };
    const hasPrev = backward ? more : start !== undefined;
    const hasNext = backward || more;
    return {
      items,
      prevCursor: hasPrev ? cursorAt(items[0], true) : null,
      nextCursor: hasNext ? cursorAt(items.at(-1), false) : null,
      ...(total === undefined ? {} : { total }),
    };
  });

/**
 * One page of a table's rows. `where` says which rows this caller may see; the caller's own
 * filters come on top of it.
 */
export const runListQuery = <
  SortKey extends string,
  Filters extends ListFilters,
  Row extends ListRow<SortKey | (keyof Filters & string)>,
  TTable extends Table,
>(
  db: ListDatabase<NoInfer<TTable>, NoInfer<Row>>,
  query: ListQueryDefinition<SortKey, Filters>,
  input: ListInput<NoInfer<SortKey>>,
  options: {
    readonly table: TTable & { readonly $inferSelect: Row };
    readonly where: SQL | undefined;
  },
): Effect.Effect<ListPage<Row>, DomainError> =>
  runListQueryFrom(db, query, input, {
    columns: getTableColumns(options.table),
    from: () => db.select().from(options.table),
    where: options.where,
  });
