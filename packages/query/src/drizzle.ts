import { Effect, Schema, Struct } from "effect";
import {
  and,
  asc,
  desc,
  eq,
  getColumnTable,
  getTableColumns,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  or,
  sql,
  type AnyColumn,
  type InferSelectModel,
  type SQL,
  type Table,
} from "drizzle-orm";
import {
  canonicalizeFilters,
  defineListQuery,
  findOneOf,
  ownValue,
  MAX_SORTS,
  QueryError,
  QueryExecutionError,
  scopeHash,
  type CursorDirection,
  type CursorPayload,
  type CursorScalar,
  type DateFilterValue,
  type FilterFieldSpec,
  type FilterSpecRecord,
  type FilterValues,
  type ListPage,
  type ListQueryDefinition,
  type NumberFilterValue,
  type SortDirection,
  type SortSpec,
  type TextFilterValue,
} from "./core";

export { QueryExecutionError };

export type SqlDialect = "pg" | "sqlite";

export interface QueryScope {
  readonly scopeKey: string;
  readonly where: ReadonlyArray<SQL | undefined>;
}

export interface TableQueryScope extends QueryScope {
  readonly dialect?: SqlDialect | undefined;
}

export interface DrizzleQueryMapping<
  SortKey extends string,
  FilterKey extends string,
> {
  readonly idColumn: AnyColumn;
  readonly sortColumns: Readonly<Record<SortKey, AnyColumn>>;
  readonly filterColumns: Readonly<Record<FilterKey, AnyColumn>>;
  readonly scope: QueryScope;
  readonly dialect?: SqlDialect | undefined;
}

export interface ListQueryCompileInput<
  SortKey extends string,
  TFilters extends FilterSpecRecord,
> {
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  readonly afterId?: string | undefined;
  readonly beforeId?: string | undefined;
  readonly offset?: number | undefined;
  readonly sortBy?: SortKey | (string & {}) | undefined;
  readonly sortOrder?: SortDirection | (string & {}) | undefined;
  readonly sorts?:
    | ReadonlyArray<{
        readonly field: SortKey | (string & {});
        readonly order: SortDirection | (string & {});
      }>
    | undefined;
  readonly filters?: FilterValues<TFilters> | undefined;
  readonly includeTotal?: boolean | undefined;
}

export interface CompiledListQuery<DefaultRow extends object = object> {
  readonly where: SQL | undefined;
  readonly countWhere: SQL | undefined;
  readonly orderBy: ReadonlyArray<SQL>;
  readonly limit: number;
  readonly offset: number;
  readonly requestedLimit: number;
  readonly direction: CursorDirection;
  readonly scopeHash: string;
  readonly effectiveSorts: ReadonlyArray<SortSpec<string>>;
  readonly includeTotal: boolean;
  readonly finalize: <Row extends object = DefaultRow>(
    rows: ReadonlyArray<Row>,
    total?: number | null,
  ) => ListPage<Row>;
}

export interface TableFilterFieldSpec<
  TSpec extends FilterFieldSpec = FilterFieldSpec,
> {
  readonly column: AnyColumn;
  readonly filter: TSpec;
}

export type TableFilterSpecRecord = Readonly<
  Record<string, TableFilterFieldSpec>
>;

export type ExtractFilterSpecs<TTableFilters extends TableFilterSpecRecord> = {
  readonly [K in keyof TTableFilters]: TTableFilters[K]["filter"];
};

interface FilterOfEntry extends Struct.Lambda {
  <Entry extends TableFilterFieldSpec>(entry: Entry): Entry["filter"];
  readonly "~lambda.out": this["~lambda.in"] extends TableFilterFieldSpec
    ? this["~lambda.in"]["filter"]
    : never;
}

const filterOfEntry = Struct.lambda<FilterOfEntry>((entry) => entry.filter);

interface ColumnOfEntry extends Struct.Lambda {
  (entry: TableFilterFieldSpec): AnyColumn;
  readonly "~lambda.out": AnyColumn;
}

const columnOfEntry = Struct.lambda<ColumnOfEntry>((entry) => entry.column);

export type SortColumnRecord = Readonly<Record<string, AnyColumn>>;

export interface TableListQuerySpec<
  TSortable extends SortColumnRecord,
  TFilters extends TableFilterSpecRecord = Readonly<Record<string, never>>,
> {
  readonly name: string;
  readonly id: AnyColumn;
  readonly defaultLimit?: number | undefined;
  readonly maxLimit?: number | undefined;
  readonly maxOffset?: number | undefined;
  readonly defaultSort: SortSpec<NoInfer<keyof TSortable & string>>;
  readonly sortable: TSortable;
  readonly filters: TFilters;
}

export type TableRow<TTable extends Table> = TTable extends {
  readonly $inferSelect: infer Row extends object;
}
  ? Row
  : InferSelectModel<TTable> & object;

export interface TableListQueryDefinition<
  TTable extends Table,
  SortKey extends string,
  TFilters extends FilterSpecRecord,
> extends ListQueryDefinition<SortKey, TFilters> {
  readonly table: TTable;
  readonly idColumn: AnyColumn;
  readonly sortColumns: Readonly<Record<SortKey, AnyColumn>>;
  readonly filterColumns: Readonly<
    Record<Extract<keyof TFilters, string>, AnyColumn>
  >;
  readonly compile: (
    rawInput: ListQueryCompileInput<SortKey, TFilters>,
    scope: TableQueryScope,
  ) => Effect.Effect<CompiledListQuery<TableRow<TTable>>, QueryError>;
}

export interface DrizzleOffsetChain<Row>
  extends PromiseLike<ReadonlyArray<Row>> {}

export interface DrizzleLimitChain<Row>
  extends PromiseLike<ReadonlyArray<Row>> {
  offset: (offset: number) => DrizzleOffsetChain<Row>;
}

export interface DrizzleOrderByChain<Row>
  extends PromiseLike<ReadonlyArray<Row>> {
  limit: (limit: number) => DrizzleLimitChain<Row>;
}

export interface DrizzleWhereChain<Row>
  extends PromiseLike<ReadonlyArray<Row>> {
  orderBy: (...columns: Array<SQL>) => DrizzleOrderByChain<Row>;
  limit: (limit: number) => DrizzleLimitChain<Row>;
}

export interface DrizzleSelectFromChain<Row>
  extends PromiseLike<ReadonlyArray<Row>> {
  where: (where: SQL | undefined) => DrizzleWhereChain<Row>;
  orderBy: (...columns: Array<SQL>) => DrizzleOrderByChain<Row>;
}

export interface DrizzleCountFromChain {
  where: (
    where: SQL | undefined,
  ) => PromiseLike<ReadonlyArray<{ readonly count: number }>>;
}

export interface DrizzleListDatabase<TTable extends Table> {
  select: () => {
    from: (table: TTable) => DrizzleSelectFromChain<TableRow<TTable>>;
  };
  $count: (source: TTable, filters?: SQL) => PromiseLike<number>;
}

export interface RunListQueryScope extends TableQueryScope {}

export interface RunListQueryCustomScope<Row extends object>
  extends TableQueryScope {
  readonly from: () => DrizzleSelectFromChain<Row>;
  readonly countFrom?: (() => DrizzleCountFromChain) | undefined;
}

/** Escapes LIKE wildcard characters (backslash, percent, underscore). */
export function escapeLikePattern(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

function inferDialect(column: AnyColumn): SqlDialect {
  return column.columnType.startsWith("SQLite") ? "sqlite" : "pg";
}

function compileLike(
  column: AnyColumn,
  pattern: string,
  dialect: SqlDialect,
): SQL {
  if (dialect === "sqlite") {
    return sql`${like(sql`lower(${column})`, pattern.toLowerCase())} escape ${"\\"}`;
  }
  return ilike(column, pattern);
}

function flipDirection(order: SortDirection): SortDirection {
  return order === "asc" ? "desc" : "asc";
}

function resolveColumnPropertyKey(column: AnyColumn): string | undefined {
  const tableColumns = getTableColumns(getColumnTable<Table>(column));
  for (const [propKey, col] of Object.entries(tableColumns)) {
    if (col === column) return propKey;
  }
  return undefined;
}

/** What a database driver can return for a column, before it becomes a cursor value. */
const decodeRowValue = Schema.decodeUnknownSync(
  Schema.Union([
    Schema.Null,
    Schema.Undefined,
    Schema.String,
    Schema.Number,
    Schema.Boolean,
    Schema.BigInt,
    Schema.Date,
    Schema.ObjectKeyword,
  ]),
);

function readOwnValue(row: object, candidateKeys: ReadonlyArray<string>) {
  for (const key of candidateKeys) {
    const descProp = Object.getOwnPropertyDescriptor(row, key);
    if (descProp !== undefined) return decodeRowValue(descProp.value);
  }
  return undefined;
}

function readRowScalar(
  row: object,
  candidateKeys: ReadonlyArray<string>,
): CursorScalar {
  const value = readOwnValue(row, candidateKeys);
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return value.toString();
  return String(value);
}

function readRowId(
  row: object,
  candidateKeys: ReadonlyArray<string>,
): string | number {
  const value = readOwnValue(row, candidateKeys);
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return value.toString();
  return value === null || value === undefined ? "" : String(value);
}

function coerceDateForColumn(
  column: AnyColumn,
  iso: string,
): Date | number | string {
  if (column.dataType === "object date") return new Date(iso);
  if (column.dataType.startsWith("number")) return Date.parse(iso);
  return iso;
}

type BoundColumnValue = string | number | boolean | Date | bigint | null;

const INT16_MIN = -32768;
const INT16_MAX = 32767;
const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const INT64_MIN = -9223372036854775808n;
const INT64_MAX = 9223372036854775807n;

function isIntegerColumn(column: AnyColumn): boolean {
  return (
    column.dataType === "number int53" ||
    column.dataType === "number int32" ||
    column.dataType === "number int16" ||
    column.dataType === "bigint" ||
    column.dataType.startsWith("bigint") ||
    /Int/.test(column.columnType)
  );
}

function validateNumberForColumn(
  column: AnyColumn,
  value: number,
  code: "INVALID_CURSOR" | "INVALID_FILTER",
  label: string,
): Effect.Effect<number, QueryError> {
  if (!Number.isFinite(value)) {
    return Effect.fail(
      new QueryError({
        code,
        message: `${label} must be a finite number`,
      }),
    );
  }
  if (isIntegerColumn(column)) {
    if (!Number.isSafeInteger(value)) {
      return Effect.fail(
        new QueryError({
          code,
          message: `${label} must be a safe integer`,
        }),
      );
    }
    if (
      column.dataType === "number int32" &&
      (value < INT32_MIN || value > INT32_MAX)
    ) {
      return Effect.fail(
        new QueryError({
          code,
          message: `${label} is out of 32-bit integer range`,
        }),
      );
    }
    if (
      column.dataType === "number int16" &&
      (value < INT16_MIN || value > INT16_MAX)
    ) {
      return Effect.fail(
        new QueryError({
          code,
          message: `${label} is out of 16-bit integer range`,
        }),
      );
    }
  }
  return Effect.succeed(value);
}

function validateBigIntString(
  raw: string,
  code: "INVALID_CURSOR" | "INVALID_FILTER",
  label: string,
): Effect.Effect<bigint, QueryError> {
  if (!/^-?\d+$/.test(raw)) {
    return Effect.fail(
      new QueryError({
        code,
        message: `${label} is not a valid integer`,
      }),
    );
  }
  const parsed = BigInt(raw);
  if (parsed < INT64_MIN || parsed > INT64_MAX) {
    return Effect.fail(
      new QueryError({
        code,
        message: `${label} is out of 64-bit integer range`,
      }),
    );
  }
  return Effect.succeed(parsed);
}

function coerceCursorValueForColumn(
  column: AnyColumn,
  value: CursorScalar,
): Effect.Effect<BoundColumnValue, QueryError> {
  if (value === null) return Effect.succeed(null);
  if (column.dataType === "object date") {
    if (typeof value === "string") {
      const parsed = Date.parse(value);
      if (Number.isNaN(parsed)) {
        return Effect.fail(
          new QueryError({
            code: "INVALID_CURSOR",
            message: "Cursor contains an invalid date value",
          }),
        );
      }
      return Effect.succeed(new Date(parsed));
    }
    if (typeof value === "number") {
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) {
        return Effect.fail(
          new QueryError({
            code: "INVALID_CURSOR",
            message: "Cursor contains an invalid date value",
          }),
        );
      }
      return Effect.succeed(date);
    }
    return Effect.fail(
      new QueryError({
        code: "INVALID_CURSOR",
        message: "Cursor date value has an unexpected type",
      }),
    );
  }
  if (column.dataType.startsWith("bigint")) {
    if (typeof value === "string") {
      return validateBigIntString(value, "INVALID_CURSOR", "Cursor bigint value");
    }
    if (typeof value === "number" && Number.isSafeInteger(value)) {
      return Effect.succeed(BigInt(value));
    }
    return Effect.fail(
      new QueryError({
        code: "INVALID_CURSOR",
        message: "Cursor contains an invalid bigint value",
      }),
    );
  }
  if (column.dataType.startsWith("number")) {
    if (typeof value === "number") {
      return validateNumberForColumn(
        column,
        value,
        "INVALID_CURSOR",
        "Cursor numeric value",
      );
    }
    return Effect.fail(
      new QueryError({
        code: "INVALID_CURSOR",
        message: "Cursor contains an invalid numeric value",
      }),
    );
  }
  if (column.dataType === "boolean") {
    if (typeof value === "boolean") return Effect.succeed(value);
    return Effect.fail(
      new QueryError({
        code: "INVALID_CURSOR",
        message: "Cursor contains an invalid boolean value",
      }),
    );
  }
  if (column.dataType.startsWith("string")) {
    if (typeof value === "string") return Effect.succeed(value);
    return Effect.fail(
      new QueryError({
        code: "INVALID_CURSOR",
        message: "Cursor contains an invalid string value",
      }),
    );
  }
  return Effect.succeed(value);
}

function coerceIdForColumn(
  column: AnyColumn,
  rawId: string,
): Effect.Effect<string | number | bigint, QueryError> {
  if (column.dataType.startsWith("bigint")) {
    return validateBigIntString(
      rawId,
      "INVALID_CURSOR",
      `Key seek id "${rawId}"`,
    );
  }
  if (column.dataType.startsWith("number")) {
    if (rawId.trim() === "") {
      return Effect.fail(
        new QueryError({
          code: "INVALID_CURSOR",
          message: "Key seek id cannot be empty for a numeric column",
        }),
      );
    }
    const parsed = Number(rawId);
    return validateNumberForColumn(
      column,
      parsed,
      "INVALID_CURSOR",
      `Key seek id "${rawId}"`,
    );
  }
  return Effect.succeed(rawId);
}

interface KeysetEntry {
  readonly column: AnyColumn;
  readonly sqlOrder: SortDirection;
  readonly value: BoundColumnValue;
}

function buildKeysetPredicate(
  entries: ReadonlyArray<KeysetEntry>,
  dialect: SqlDialect,
): SQL {
  const branches: Array<SQL> = [];
  for (const [i, current] of entries.entries()) {
    const nullsFirst =
      dialect === "pg"
        ? current.sqlOrder === "desc"
        : current.sqlOrder === "asc";

    let strictTerm: SQL | undefined;
    if (current.value === null) {
      if (nullsFirst) {
        strictTerm = isNotNull(current.column);
      } else {
        continue;
      }
    } else {
      const cmp =
        current.sqlOrder === "asc"
          ? gt(current.column, current.value)
          : lt(current.column, current.value);
      strictTerm = nullsFirst ? cmp : or(cmp, isNull(current.column));
    }
    if (strictTerm === undefined) continue;

    const conjuncts: Array<SQL> = entries
      .slice(0, i)
      .map((prev) =>
        prev.value === null ? isNull(prev.column) : eq(prev.column, prev.value),
      );
    conjuncts.push(strictTerm);
    const branch = conjuncts.length === 1 ? strictTerm : and(...conjuncts);
    if (branch !== undefined) branches.push(branch);
  }

  const [onlyBranch] = branches;
  if (onlyBranch === undefined) return sql`1 = 0`;
  if (branches.length === 1) return onlyBranch;
  return or(...branches) ?? sql`1 = 0`;
}

function compileTextFilter(
  column: AnyColumn,
  value: TextFilterValue,
  dialect: SqlDialect,
): ReadonlyArray<SQL> {
  const predicates: Array<SQL> = [];
  if (value.eq !== undefined) {
    predicates.push(eq(column, value.eq));
  }
  if (value.contains !== undefined) {
    predicates.push(
      compileLike(column, `%${escapeLikePattern(value.contains)}%`, dialect),
    );
  }
  if (value.startsWith !== undefined) {
    predicates.push(
      compileLike(column, `${escapeLikePattern(value.startsWith)}%`, dialect),
    );
  }
  if (value.in !== undefined) {
    predicates.push(
      value.in.length === 0 ? sql`1 = 0` : inArray(column, [...value.in]),
    );
  }
  return predicates;
}

function compileNumberFilter(
  column: AnyColumn,
  value: NumberFilterValue,
  filterKey: string,
): Effect.Effect<ReadonlyArray<SQL>, QueryError> {
  return Effect.gen(function* () {
    const label = `Filter "${filterKey}"`;
    const isBigInt = column.dataType.startsWith("bigint");
    const bind = (n: number) =>
      validateNumberForColumn(column, n, "INVALID_FILTER", label).pipe(
        Effect.map((valid) => (isBigInt ? BigInt(valid) : valid)),
      );
    const predicates: Array<SQL> = [];
    if (value.eq !== undefined) predicates.push(eq(column, yield* bind(value.eq)));
    if (value.gt !== undefined) predicates.push(gt(column, yield* bind(value.gt)));
    if (value.gte !== undefined) predicates.push(gte(column, yield* bind(value.gte)));
    if (value.lt !== undefined) predicates.push(lt(column, yield* bind(value.lt)));
    if (value.lte !== undefined) predicates.push(lte(column, yield* bind(value.lte)));
    if (value.in !== undefined) {
      if (value.in.length === 0) {
        predicates.push(sql`1 = 0`);
      } else {
        const boundValues: Array<number | bigint> = [];
        for (const item of value.in) {
          boundValues.push(yield* bind(item));
        }
        predicates.push(inArray(column, boundValues));
      }
    }
    return predicates;
  });
}

function compileDateFilter(
  column: AnyColumn,
  value: DateFilterValue,
): ReadonlyArray<SQL> {
  const predicates: Array<SQL> = [];
  if (value.eq !== undefined) {
    predicates.push(eq(column, coerceDateForColumn(column, value.eq)));
  }
  if (value.gt !== undefined) {
    predicates.push(gt(column, coerceDateForColumn(column, value.gt)));
  }
  if (value.gte !== undefined) {
    predicates.push(gte(column, coerceDateForColumn(column, value.gte)));
  }
  if (value.lt !== undefined) {
    predicates.push(lt(column, coerceDateForColumn(column, value.lt)));
  }
  if (value.lte !== undefined) {
    predicates.push(lte(column, coerceDateForColumn(column, value.lte)));
  }
  return predicates;
}

export function compileListQuery<
  DefaultRow extends object = object,
  SortKey extends string = string,
  TFilters extends FilterSpecRecord = FilterSpecRecord,
>(
  def: ListQueryDefinition<SortKey, TFilters>,
  rawInput: ListQueryCompileInput<NoInfer<SortKey>, NoInfer<TFilters>>,
  mapping: DrizzleQueryMapping<
    NoInfer<SortKey>,
    Extract<keyof NoInfer<TFilters>, string>
  >,
): Effect.Effect<CompiledListQuery<DefaultRow>, QueryError> {
  return Effect.gen(function* () {
    const dialect: SqlDialect = mapping.dialect ?? inferDialect(mapping.idColumn);

    // 1. Validate limit
    const requestedLimit = rawInput.limit ?? def.defaultLimit;
    if (
      !Number.isInteger(requestedLimit) ||
      requestedLimit < 1 ||
      requestedLimit > def.maxLimit
    ) {
      return yield* new QueryError({
        code: "INVALID_LIMIT",
        message: `Limit must be an integer between 1 and ${def.maxLimit}`,
      });
    }

    // 2. Reject conflicting pagination modes
    const hasCursor = rawInput.cursor !== undefined;
    const hasOffset = rawInput.offset !== undefined;
    const hasAfterId = rawInput.afterId !== undefined;
    const hasBeforeId = rawInput.beforeId !== undefined;
    if (
      (hasCursor && hasOffset) ||
      (hasCursor && (hasAfterId || hasBeforeId)) ||
      (hasAfterId && hasBeforeId) ||
      (hasOffset && (hasAfterId || hasBeforeId))
    ) {
      return yield* new QueryError({
        code: "CONFLICTING_PAGINATION",
        message:
          "Cannot combine cursor, offset, afterId, and beforeId pagination parameters",
      });
    }

    // 3. Validate offset
    const offset = rawInput.offset ?? 0;
    if (!Number.isInteger(offset) || offset < 0 || offset > def.maxOffset) {
      return yield* new QueryError({
        code: "OFFSET_TOO_LARGE",
        message: `Offset must be an integer between 0 and ${def.maxOffset}`,
      });
    }

    // 4. Validate and normalize effective sorts
    const effectiveSorts: Array<SortSpec<SortKey>> = [];
    if (rawInput.sorts !== undefined && rawInput.sorts.length > 0) {
      if (rawInput.sorts.length > MAX_SORTS) {
        return yield* new QueryError({
          code: "INVALID_SORT",
          message: `At most ${MAX_SORTS} sort fields are allowed`,
        });
      }
      const seenFields = new Set<string>();
      for (const sortItem of rawInput.sorts) {
        const field = findOneOf(def.sortable, sortItem.field);
        if (field === undefined) {
          return yield* new QueryError({
            code: "INVALID_SORT",
            message: `Field "${sortItem.field}" is not sortable`,
          });
        }
        if (sortItem.order !== "asc" && sortItem.order !== "desc") {
          return yield* new QueryError({
            code: "INVALID_SORT",
            message: `Sort order "${sortItem.order}" must be "asc" or "desc"`,
          });
        }
        const normalizedOrder: SortDirection =
          sortItem.order === "asc" ? "asc" : "desc";
        if (seenFields.has(field)) {
          return yield* new QueryError({
            code: "INVALID_SORT",
            message: `Duplicate sort field "${field}"`,
          });
        }
        seenFields.add(field);
        effectiveSorts.push({ field, order: normalizedOrder });
      }
    } else {
      const requestedSortBy = rawInput.sortBy ?? def.defaultSort.field;
      const sortBy = findOneOf(def.sortable, requestedSortBy);
      const sortOrder = rawInput.sortOrder ?? def.defaultSort.order;
      if (sortBy === undefined) {
        return yield* new QueryError({
          code: "INVALID_SORT",
          message: `Field "${requestedSortBy}" is not sortable`,
        });
      }
      if (sortOrder !== "asc" && sortOrder !== "desc") {
        return yield* new QueryError({
          code: "INVALID_SORT",
          message: `Sort order "${sortOrder}" must be "asc" or "desc"`,
        });
      }
      const normalizedOrder: SortDirection =
        sortOrder === "asc" ? "asc" : "desc";
      effectiveSorts.push({ field: sortBy, order: normalizedOrder });
    }

    // Verify all sort columns exist in mapping
    for (const sortSpec of effectiveSorts) {
      if (!Object.hasOwn(mapping.sortColumns, sortSpec.field)) {
        return yield* new QueryError({
          code: "INVALID_SORT",
          message: `Sort field "${sortSpec.field}" is not mapped to a column`,
        });
      }
    }

    // 5. Validate and compile filters
    const filterPredicates: Array<SQL> = [];
    if (rawInput.filters !== undefined) {
      for (const [filterKey, rawFilterValue] of Object.entries(
        rawInput.filters,
      )) {
        if (rawFilterValue === undefined) continue;
        if (!Object.hasOwn(def.filters, filterKey)) {
          return yield* new QueryError({
            code: "INVALID_FILTER",
            message: `Filter field "${filterKey}" is not supported`,
          });
        }
        const fieldSpec: FilterFieldSpec = def.filters[filterKey];
        const column = ownValue<AnyColumn>(mapping.filterColumns, filterKey);
        if (column === undefined) {
          return yield* new QueryError({
            code: "INVALID_FILTER",
            message: `Filter field "${filterKey}" is not mapped to a column`,
          });
        }
        if (fieldSpec.kind === "text") {
          const decoded = yield* Schema.decodeUnknownEffect(fieldSpec.schema)(
            rawFilterValue,
          ).pipe(
            Effect.mapError(
              () =>
                new QueryError({
                  code: "INVALID_FILTER",
                  message: `Invalid text filter value for "${filterKey}"`,
                }),
            ),
          );
          filterPredicates.push(...compileTextFilter(column, decoded, dialect));
        } else if (fieldSpec.kind === "number") {
          const decoded = yield* Schema.decodeUnknownEffect(fieldSpec.schema)(
            rawFilterValue,
          ).pipe(
            Effect.mapError(
              () =>
                new QueryError({
                  code: "INVALID_FILTER",
                  message: `Invalid number filter value for "${filterKey}"`,
                }),
            ),
          );
          filterPredicates.push(
            ...(yield* compileNumberFilter(column, decoded, filterKey)),
          );
        } else if (fieldSpec.kind === "boolean") {
          const decoded = yield* Schema.decodeUnknownEffect(fieldSpec.schema)(
            rawFilterValue,
          ).pipe(
            Effect.mapError(
              () =>
                new QueryError({
                  code: "INVALID_FILTER",
                  message: `Invalid boolean filter value for "${filterKey}"`,
                }),
            ),
          );
          if (decoded.eq !== undefined) {
            filterPredicates.push(eq(column, decoded.eq));
          }
        } else if (fieldSpec.kind === "enum") {
          const decoded = yield* Schema.decodeUnknownEffect(fieldSpec.schema)(
            rawFilterValue,
          ).pipe(
            Effect.mapError(
              () =>
                new QueryError({
                  code: "INVALID_FILTER",
                  message: `Invalid enum filter value for "${filterKey}"`,
                }),
            ),
          );
          if (decoded.eq !== undefined) {
            filterPredicates.push(eq(column, decoded.eq));
          }
          if (decoded.in !== undefined) {
            filterPredicates.push(
              decoded.in.length === 0
                ? sql`1 = 0`
                : inArray(column, [...decoded.in]),
            );
          }
        } else if (fieldSpec.kind === "date") {
          const decoded = yield* Schema.decodeUnknownEffect(fieldSpec.schema)(
            rawFilterValue,
          ).pipe(
            Effect.mapError(
              () =>
                new QueryError({
                  code: "INVALID_FILTER",
                  message: `Invalid date filter value for "${filterKey}"`,
                }),
            ),
          );
          filterPredicates.push(...compileDateFilter(column, decoded));
        } else {
          return yield* new QueryError({
            code: "INVALID_FILTER",
            message: `Filter field "${filterKey}" is not supported`,
          });
        }
      }
    }

    // 6. Compute scope hash binding query name + tenant/scope + sorts + filters
    const canonicalFilters = canonicalizeFilters(def.filters, rawInput.filters);
    const expectedScopeHash = scopeHash({
      name: def.name,
      scopeKey: mapping.scope.scopeKey,
      sorts: effectiveSorts.map((s) => `${s.field}:${s.order}`),
      filters: canonicalFilters,
    });

    // 7. Decode cursor and determine navigation direction
    let decodedCursor: CursorPayload | undefined;
    let direction: CursorDirection = "forward";
    if (rawInput.cursor !== undefined) {
      decodedCursor = yield* def.decodeCursor(
        rawInput.cursor,
        expectedScopeHash,
      );
      if (decodedCursor.values.length !== effectiveSorts.length) {
        return yield* new QueryError({
          code: "INVALID_CURSOR",
          message: "Cursor sort tuple length does not match query sorts",
        });
      }
      direction = decodedCursor.direction;
    } else if (rawInput.beforeId !== undefined) {
      direction = "backward";
    }

    // 8. Build logical sort tuple ALWAYS ending with idColumn tie-breaker
    // effectiveSorts always holds at least one entry: explicit sorts or the default.
    const primaryOrder: SortDirection = effectiveSorts[0].order;
    const lastSortColumn =
      mapping.sortColumns[effectiveSorts[effectiveSorts.length - 1].field];
    const endsWithIdColumn = lastSortColumn === mapping.idColumn;

    interface OrderEntry {
      readonly column: AnyColumn;
      readonly logicalOrder: SortDirection;
      readonly sqlOrder: SortDirection;
    }

    const orderEntries: Array<OrderEntry> = effectiveSorts.map((s) => {
      const sqlOrder =
        direction === "backward" ? flipDirection(s.order) : s.order;
      return {
        column: mapping.sortColumns[s.field],
        logicalOrder: s.order,
        sqlOrder,
      };
    });

    if (!endsWithIdColumn) {
      const idSqlOrder =
        direction === "backward" ? flipDirection(primaryOrder) : primaryOrder;
      orderEntries.push({
        column: mapping.idColumn,
        logicalOrder: primaryOrder,
        sqlOrder: idSqlOrder,
      });
    }

    const orderBy: ReadonlyArray<SQL> = orderEntries.map((entry) =>
      entry.sqlOrder === "asc" ? asc(entry.column) : desc(entry.column),
    );

    // 9. Compile keyset cursor or direct key seek predicate
    const keySeekId = rawInput.afterId ?? rawInput.beforeId;
    let paginationPredicate: SQL | undefined;
    if (decodedCursor !== undefined) {
      const keysetEntries: Array<KeysetEntry> = [];
      // The cursor tuple length was checked against effectiveSorts above, and
      // orderEntries starts with one entry per effective sort.
      for (const [i, value] of decodedCursor.values.entries()) {
        const entry = orderEntries[i];
        const coerced = yield* coerceCursorValueForColumn(entry.column, value);
        keysetEntries.push({
          column: entry.column,
          sqlOrder: entry.sqlOrder,
          value: coerced,
        });
      }
      if (!endsWithIdColumn) {
        const idEntry = orderEntries[orderEntries.length - 1];
        const coercedId = yield* coerceCursorValueForColumn(
          idEntry.column,
          decodedCursor.id,
        );
        keysetEntries.push({
          column: idEntry.column,
          sqlOrder: idEntry.sqlOrder,
          value: coercedId,
        });
      }
      paginationPredicate = buildKeysetPredicate(keysetEntries, dialect);
    } else if (keySeekId !== undefined) {
      const isIdOnlySort =
        effectiveSorts.length === 1 &&
        mapping.sortColumns[effectiveSorts[0].field] === mapping.idColumn;
      if (!isIdOnlySort) {
        return yield* new QueryError({
          code: "INVALID_CURSOR",
          message:
            "afterId and beforeId key seek require sorting solely by the id column",
        });
      }
      const idVal = yield* coerceIdForColumn(mapping.idColumn, keySeekId);
      const idLogicalOrder = orderEntries[orderEntries.length - 1].logicalOrder;
      paginationPredicate =
        rawInput.afterId !== undefined
          ? idLogicalOrder === "asc"
            ? gt(mapping.idColumn, idVal)
            : lt(mapping.idColumn, idVal)
          : idLogicalOrder === "asc"
            ? lt(mapping.idColumn, idVal)
            : gt(mapping.idColumn, idVal);
    }

    // 10. Combine mandatory scope predicates FIRST, then filters, then pagination
    const countPredicates: Array<SQL> = [];
    for (const scopeCond of mapping.scope.where) {
      if (scopeCond !== undefined) countPredicates.push(scopeCond);
    }
    for (const filterCond of filterPredicates) {
      countPredicates.push(filterCond);
    }

    const countWhere: SQL | undefined =
      countPredicates.length === 0
        ? undefined
        : countPredicates.length === 1
          ? countPredicates[0]
          : and(...countPredicates);

    const allPredicates: Array<SQL> = [...countPredicates];
    if (paginationPredicate !== undefined) {
      allPredicates.push(paginationPredicate);
    }

    const where: SQL | undefined =
      allPredicates.length === 0
        ? undefined
        : allPredicates.length === 1
          ? allPredicates[0]
          : and(...allPredicates);

    // 11. Precompute row property lookup keys for finalize()
    const idPropertyKey = resolveColumnPropertyKey(mapping.idColumn);
    const idCandidateKeys = [
      ...(idPropertyKey !== undefined ? [idPropertyKey] : []),
      mapping.idColumn.name,
      "id",
    ];
    const sortCandidateKeysList: ReadonlyArray<ReadonlyArray<string>> =
      effectiveSorts.map((sortSpec) => {
        const col = mapping.sortColumns[sortSpec.field];
        const propKey = resolveColumnPropertyKey(col);
        return [
          ...(propKey !== undefined ? [propKey] : []),
          sortSpec.field,
          col.name,
        ];
      });

    const hasStartingAnchor =
      decodedCursor !== undefined ||
      rawInput.afterId !== undefined ||
      offset > 0;

    const finalize = <Row extends object = DefaultRow>(
      rows: ReadonlyArray<Row>,
      total?: number | null,
    ): ListPage<Row> => {
      const hasMore = rows.length > requestedLimit;
      const sliced = hasMore ? rows.slice(0, requestedLimit) : [...rows];
      const items = direction === "backward" ? sliced.reverse() : sliced;

      const encodeRowCursor = (row: Row, cursorDir: CursorDirection): string =>
        def.encodeCursor({
          scopeHash: expectedScopeHash,
          direction: cursorDir,
          values: sortCandidateKeysList.map((keys) => readRowScalar(row, keys)),
          id: readRowId(row, idCandidateKeys),
        });

      let nextCursor: string | null = null;
      let prevCursor: string | null = null;
      const firstRow = items[0];
      const lastRow = items.at(-1);
      if (firstRow !== undefined && lastRow !== undefined) {
        if (direction === "forward") {
          nextCursor = hasMore ? encodeRowCursor(lastRow, "forward") : null;
          prevCursor = hasStartingAnchor
            ? encodeRowCursor(firstRow, "backward")
            : null;
        } else {
          prevCursor = hasMore ? encodeRowCursor(firstRow, "backward") : null;
          nextCursor = encodeRowCursor(lastRow, "forward");
        }
      }

      if (total !== undefined) {
        return {
          items,
          nextCursor,
          prevCursor,
          hasMore,
          total,
          limit: requestedLimit,
        };
      }
      return {
        items,
        nextCursor,
        prevCursor,
        hasMore,
        limit: requestedLimit,
      };
    };

    return {
      where,
      countWhere,
      orderBy,
      limit: requestedLimit + 1,
      offset,
      requestedLimit,
      direction,
      scopeHash: expectedScopeHash,
      effectiveSorts,
      includeTotal: rawInput.includeTotal ?? false,
      finalize,
    };
  });
}

/**
 * Define a single-layer Drizzle-bound list query specification.
 * Browser-safe (uses only pure drizzle-orm column metadata, zero Node/driver imports)
 * and compiles directly into Drizzle predicates/orderBy without repeating column maps.
 */
export function defineTableListQuery<
  const TTable extends Table,
  const TSortable extends SortColumnRecord,
  const TFilters extends TableFilterSpecRecord = Readonly<Record<string, never>>,
>(
  table: TTable,
  spec: TableListQuerySpec<TSortable, TFilters>,
): TableListQueryDefinition<
  TTable,
  keyof TSortable & string,
  ExtractFilterSpecs<TFilters>
> {
  type SortKey = keyof TSortable & string;
  type FilterSpecs = ExtractFilterSpecs<TFilters>;
  type FilterKey = Extract<keyof FilterSpecs, string>;

  const sortableKeys: Array<SortKey> = Struct.keys(spec.sortable);
  const filterSpecs: FilterSpecs = Struct.map(spec.filters, filterOfEntry);
  const filterColumns: Readonly<Record<FilterKey, AnyColumn>> = Struct.map(
    spec.filters,
    columnOfEntry,
  );
  const sortColumns: Readonly<Record<SortKey, AnyColumn>> = spec.sortable;
  const defaultDialect = inferDialect(spec.id);

  const baseDef = defineListQuery<SortKey, FilterSpecs>({
    name: spec.name,
    defaultLimit: spec.defaultLimit,
    maxLimit: spec.maxLimit,
    maxOffset: spec.maxOffset,
    defaultSort: spec.defaultSort,
    sortable: sortableKeys,
    filters: filterSpecs,
  });

  const compile = (
    rawInput: ListQueryCompileInput<SortKey, FilterSpecs>,
    scope: TableQueryScope,
  ): Effect.Effect<CompiledListQuery<TableRow<TTable>>, QueryError> =>
    compileListQuery<TableRow<TTable>, SortKey, FilterSpecs>(
      baseDef,
      rawInput,
      {
        idColumn: spec.id,
        sortColumns,
        filterColumns,
        scope,
        dialect: scope.dialect ?? defaultDialect,
      },
    );

  return {
    ...baseDef,
    table,
    idColumn: spec.id,
    sortColumns,
    filterColumns,
    compile,
  };
}

function toExecutionError<Cause>(_cause: Cause): QueryExecutionError {
  return new QueryExecutionError({
    message: "List query execution failed",
  });
}

export function runListQuery<
  TTable extends Table,
  SortKey extends string,
  TFilters extends FilterSpecRecord,
  Row extends object,
>(
  db: DrizzleListDatabase<NoInfer<TTable>>,
  table: TTable,
  query: TableListQueryDefinition<NoInfer<TTable>, SortKey, TFilters>,
  rawInput: ListQueryCompileInput<NoInfer<SortKey>, NoInfer<TFilters>>,
  scope: RunListQueryCustomScope<Row>,
): Effect.Effect<ListPage<Row>, QueryError | QueryExecutionError>;

export function runListQuery<
  TTable extends Table,
  SortKey extends string,
  TFilters extends FilterSpecRecord,
>(
  db: DrizzleListDatabase<NoInfer<TTable>>,
  table: TTable,
  query: TableListQueryDefinition<NoInfer<TTable>, SortKey, TFilters>,
  rawInput: ListQueryCompileInput<NoInfer<SortKey>, NoInfer<TFilters>>,
  scope: RunListQueryScope,
): Effect.Effect<
  ListPage<TableRow<TTable>>,
  QueryError | QueryExecutionError
>;

export function runListQuery<
  TTable extends Table,
  SortKey extends string,
  TFilters extends FilterSpecRecord,
  Row extends object = TableRow<TTable>,
>(
  db: DrizzleListDatabase<NoInfer<TTable>>,
  table: TTable,
  query: TableListQueryDefinition<NoInfer<TTable>, SortKey, TFilters>,
  rawInput: ListQueryCompileInput<NoInfer<SortKey>, NoInfer<TFilters>>,
  scope: RunListQueryScope | RunListQueryCustomScope<Row>,
): Effect.Effect<
  ListPage<Row> | ListPage<TableRow<TTable>>,
  QueryError | QueryExecutionError
> {
  return Effect.gen(function* () {
    const compiled = yield* query.compile(rawInput, scope);
    const countTable = Effect.tryPromise({
      try: () => Promise.resolve(db.$count(table, compiled.countWhere)),
      catch: toExecutionError,
    });
    if (!("from" in scope)) {
      return yield* fetchListPage(compiled, db.select().from(table), countTable);
    }
    const countFrom = scope.countFrom;
    const count =
      countFrom === undefined
        ? countTable
        : Effect.tryPromise({
            try: () => Promise.resolve(countFrom().where(compiled.countWhere)),
            catch: toExecutionError,
          }).pipe(Effect.map((countRows) => countRows[0]?.count ?? 0));
    return yield* fetchListPage(compiled, scope.from(), count);
  });
}

function fetchListPage<Row extends object>(
  compiled: CompiledListQuery,
  selectFrom: DrizzleSelectFromChain<Row>,
  count: Effect.Effect<number, QueryExecutionError>,
): Effect.Effect<ListPage<Row>, QueryExecutionError> {
  return Effect.gen(function* () {
    const rows = yield* Effect.tryPromise({
      try: () =>
        Promise.resolve(
          selectFrom
            .where(compiled.where)
            .orderBy(...compiled.orderBy)
            .limit(compiled.limit)
            .offset(compiled.offset),
        ),
      catch: toExecutionError,
    });
    if (!compiled.includeTotal) {
      return compiled.finalize<Row>(rows);
    }
    return compiled.finalize<Row>(rows, yield* count);
  });
}
