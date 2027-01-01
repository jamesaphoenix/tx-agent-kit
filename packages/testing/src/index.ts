import * as Arbitrary from "effect/Arbitrary";
import { Array as Arr, Effect, Hash, Option, Schema } from "effect";
import {
  getTableColumns,
  getTableName,
  is,
  SQL,
  type AnyColumn,
  type InferInsertModel,
  type InferSelectModel,
  type Table,
} from "drizzle-orm";
import {
  createInsertSchema,
  createSelectSchema,
  type BuildSchema,
} from "drizzle-orm/effect-schema";

export { testSentry } from "./sentry";

/** Numbers the rows of a test. Two contexts with different namespaces never make the same id. */
export interface FactoryContext {
  readonly namespace: string;
  readonly nextNumber: () => number;
}

export const makeFactoryContext = ({
  namespace,
  start = 1,
}: {
  readonly namespace: string;
  readonly start?: number;
}): FactoryContext => {
  let next = start;
  return { namespace, nextNumber: () => next++ };
};

/** The context of the Vitest worker that runs the test, so that workers can share a database. */
export const workerContext = makeFactoryContext({
  namespace: `w${process.env.VITEST_WORKER_ID ?? "0"}`,
});

/** What makes a row different from every other one. */
export interface FactoryRow {
  readonly seq: number;
  /** The namespace and the number, such as "w1-7". */
  readonly unique: string;
}

export class FactoryError extends Schema.TaggedError<FactoryError>()(
  "FactoryError",
  {
    table: Schema.String,
    message: Schema.String,
    /** The original error. One from the database has the database's own code. */
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

const isFactoryError = Schema.is(FactoryError);

export interface DrizzleInsertReturning<TRow> {
  returning: () => PromiseLike<ReadonlyArray<TRow>>;
}

export interface DrizzleInsertValues<TInsert, TRow> {
  values: {
    (row: TInsert): DrizzleInsertReturning<TRow>;
    (rows: Array<TInsert>): DrizzleInsertReturning<TRow>;
  };
}

export interface DrizzleInsertDb<TTable extends Table> {
  insert: (
    table: TTable,
  ) => DrizzleInsertValues<InferInsertModel<TTable>, InferSelectModel<TTable>>;
}

export type FactoryOverridesInput<
  TTable extends Table,
  TRequired extends keyof InferInsertModel<TTable> = never,
> = [TRequired] extends [never]
  ? Partial<InferInsertModel<TTable>>
  : Pick<InferInsertModel<TTable>, TRequired> &
      Partial<InferInsertModel<TTable>>;

export type FactoryOverridesArgs<
  TTable extends Table,
  TRequired extends keyof InferInsertModel<TTable> = never,
> = [TRequired] extends [never]
  ? [overrides?: FactoryOverridesInput<TTable, TRequired>]
  : [overrides: FactoryOverridesInput<TTable, TRequired>];

export type FactoryManyOverridesArgs<
  TTable extends Table,
  TRequired extends keyof InferInsertModel<TTable> = never,
> = [TRequired] extends [never]
  ? [
      overrides?:
        | FactoryOverridesInput<TTable, TRequired>
        | ((index: number) => FactoryOverridesInput<TTable, TRequired>),
    ]
  : [
      overrides:
        | FactoryOverridesInput<TTable, TRequired>
        | ((index: number) => FactoryOverridesInput<TTable, TRequired>),
    ];

export interface TableFactoryConfig<
  TTable extends Table,
  TRequired extends keyof InferInsertModel<TTable> = never,
> {
  readonly required?: ReadonlyArray<TRequired> | undefined;
  readonly defaults?:
    | ((row: FactoryRow) => Partial<InferInsertModel<TTable>>)
    | undefined;
  readonly rowDefaults?:
    | ((row: FactoryRow) => Partial<InferSelectModel<TTable>>)
    | undefined;
}

export interface TableFactory<
  TTable extends Table,
  TRequired extends keyof InferInsertModel<TTable> = never,
> {
  readonly table: TTable;
  readonly insertSchema: BuildSchema<"insert", TTable["_"]["columns"], undefined>;
  readonly selectSchema: BuildSchema<"select", TTable["_"]["columns"], undefined>;
  readonly arbitrary: Arbitrary.Arbitrary<InferInsertModel<TTable>>;
  readonly buildInsert: (
    context: FactoryContext,
    ...args: FactoryOverridesArgs<TTable, TRequired>
  ) => InferInsertModel<TTable>;
  readonly buildRow: (
    context: FactoryContext,
    ...args: FactoryOverridesArgs<TTable, TRequired>
  ) => InferSelectModel<TTable>;
  readonly buildMany: (
    context: FactoryContext,
    count: number,
    ...args: FactoryManyOverridesArgs<TTable, TRequired>
  ) => Array<InferInsertModel<TTable>>;
  readonly sampleEffect: (
    count?: number,
    seed?: string | number,
  ) => Effect.Effect<
    ReadonlyArray<InferInsertModel<TTable>>,
    Arbitrary.SampleError
  >;
  readonly insert: (
    context: FactoryContext,
    db: DrizzleInsertDb<TTable>,
    ...args: FactoryOverridesArgs<TTable, TRequired>
  ) => Promise<InferSelectModel<TTable>>;
  readonly insertMany: (
    context: FactoryContext,
    db: DrizzleInsertDb<TTable>,
    count: number,
    ...args: FactoryManyOverridesArgs<TTable, TRequired>
  ) => Promise<Array<InferSelectModel<TTable>>>;
  readonly insertEffect: (
    context: FactoryContext,
    db: DrizzleInsertDb<TTable>,
    ...args: FactoryOverridesArgs<TTable, TRequired>
  ) => Effect.Effect<InferSelectModel<TTable>, FactoryError>;
}

// A value destined for one column. Overrides and column defaults can be any
// column data, so built records are decoded with the table schema before use.
type ColumnData = AnyColumn["_"]["data"];

/** What a rule can look at to make a value for one column. */
interface ColumnContext extends FactoryRow {
  readonly namespace: string;
  readonly table: string;
  readonly key: string;
  readonly column: AnyColumn;
}

type ColumnRule = (context: ColumnContext) => Option.Option<ColumnData>;

const when =
  (
    applies: (context: ColumnContext) => boolean,
    value: (context: ColumnContext) => ColumnData,
  ): ColumnRule =>
  (context) =>
    applies(context) ? Option.some(value(context)) : Option.none();

const ofType = (
  type: AnyColumn["dataType"],
  value: (context: ColumnContext) => ColumnData,
) => when(({ column }) => column.dataType === type, value);

/** Text goes by the name of its column, because the type does not say what is in it. */
const textNamed = (name: RegExp, value: (context: ColumnContext) => string) =>
  when(({ column, key }) => column.dataType === "string" && name.test(key), value);

/** Shortens the start of a value that is too long, because its end is what makes it unique. */
const clampKeepingSuffix = (prefix: string, suffix: string, max?: number): string =>
  max === undefined
    ? prefix + suffix
    : prefix.slice(0, Math.max(0, max - suffix.length)) + suffix;

const uuid = ({ namespace, seq }: ColumnContext) => {
  const hex = (value: number, length: number) =>
    value.toString(16).padStart(length, "0");
  return `${hex(Hash.string(namespace) >>> 0, 8)}-0000-4000-8000-${hex(seq, 12)}`;
};

/** One second later for each row. */
const instant = ({ seq }: ColumnContext) =>
  new Date(Date.UTC(2026, 0, 1) + seq * 1000);

/** The first rule that gives a value wins. What the table declares comes before any example. */
const columnRules: ReadonlyArray<ColumnRule> = [
  // A default in SQL is for the database to work out, so an example takes its place.
  ({ column }) =>
    is(column.default, SQL) ? Option.none() : Option.fromUndefinedOr(column.default),
  ({ column }) => {
    const value = column.defaultFn?.();
    return is(value, SQL) ? Option.none() : Option.fromUndefinedOr(value);
  },
  when(({ column }) => !column.notNull, () => null),
  when(({ column }) => "dimensions" in column && column.dimensions !== 0, () => []),
  ({ column }) => Arr.head(column.enumValues ?? []),
  ofType("boolean", () => false),
  ofType("object json", () => ({})),
  ofType("object date", instant),
  ofType("string timestamp", (context) => instant(context).toISOString()),
  ofType("string date", ({ seq }) => new Date(Date.UTC(2026, 0, 1 + seq)).toISOString().slice(0, 10)),
  ofType("string uuid", uuid),
  ofType("string numeric", ({ seq }) => String(seq)),
  when(({ column }) => column.dataType.startsWith("bigint"), ({ seq }) => BigInt(seq)),
  // A whole number called createdAt is a time in milliseconds.
  when(
    ({ column, key }) => column.dataType.startsWith("number") && key.endsWith("At"),
    (context) => instant(context).getTime(),
  ),
  when(({ column }) => column.dataType.startsWith("number"), ({ seq }) => seq),
  textNamed(/email/i, ({ column, unique }) =>
    clampKeepingSuffix("test", `-${unique}@example.test`, column.length),
  ),
  textNamed(/url/i, ({ column, table, unique }) =>
    clampKeepingSuffix(`https://example.test/${table}`, `/${unique}`, column.length),
  ),
  textNamed(/slug/i, ({ column, table, unique }) =>
    clampKeepingSuffix(table, `-${unique}`, column.length),
  ),
  textNamed(/^id$|Id$/, ({ column, key, table, unique }) =>
    clampKeepingSuffix(`${table}_${key}`, `-${unique}`, column.length),
  ),
  ofType("string", ({ column, key, unique }) =>
    clampKeepingSuffix(key, `-${unique}`, column.length),
  ),
];

const columnValue = (context: ColumnContext): ColumnData =>
  Option.getOrThrowWith(
    Arr.findFirst(columnRules, (rule) => rule(context)),
    () =>
      new FactoryError({
        table: context.table,
        message: `No rule makes a value for "${context.table}.${context.key}" (${context.column.getSQLType()}). Give it one in the factory's defaults or in the test.`,
      }),
  );

/** A serial, identity or generated column: only the database knows what a new row gets. */
const isAssignedByDatabase = (column: AnyColumn) =>
  column.generated !== undefined ||
  column.generatedIdentity !== undefined ||
  (column.hasDefault &&
    column.default === undefined &&
    column.defaultFn === undefined &&
    column.onUpdateFn === undefined);

const definedProperty = (
  source: object | undefined,
  key: string,
): Option.Option<ColumnData> =>
  source === undefined
    ? Option.none()
    : Option.fromUndefinedOr(Object.getOwnPropertyDescriptor(source, key)?.value);

const buildTableRecord = <
  TTable extends Table,
  TRequired extends keyof InferInsertModel<TTable>,
>(
  meta: {
    readonly tableName: string;
    readonly columns: Readonly<Record<string, AnyColumn>>;
    readonly config?: TableFactoryConfig<TTable, TRequired> | undefined;
  },
  { namespace, nextNumber }: FactoryContext,
  mode: "insert" | "row",
  overrides?: FactoryOverridesInput<TTable, TRequired>,
): Record<string, ColumnData> => {
  const seq = nextNumber();
  const row = { seq, unique: `${namespace}-${seq}` };
  const sources = [
    overrides,
    mode === "row" ? meta.config?.rowDefaults?.(row) : undefined,
    meta.config?.defaults?.(row),
  ];
  const record: Record<string, ColumnData> = {};
  for (const [key, column] of Object.entries(meta.columns)) {
    const given = Arr.findFirst(sources, (source) => definedProperty(source, key));
    if (Option.isSome(given)) record[key] = given.value;
    else if (mode === "row" || !isAssignedByDatabase(column))
      record[key] = columnValue({ ...row, namespace, table: meta.tableName, key, column });
  }
  return record;
};

const insertTableRow = async <TTable extends Table>(
  table: TTable,
  tableName: string,
  db: DrizzleInsertDb<TTable>,
  row: InferInsertModel<TTable>,
): Promise<InferSelectModel<TTable>> => {
  const inserted = await db.insert(table).values(row).returning();
  const first = inserted[0];
  if (first === undefined) {
    return Promise.reject(
      new FactoryError({
        table: tableName,
        message: `Insert into "${tableName}" returned no rows`,
      }),
    );
  }
  return first;
};

export function makeTableFactory<
  TTable extends Table,
  const TRequired extends keyof InferInsertModel<TTable> = never,
>(
  table: TTable,
  config?: TableFactoryConfig<TTable, TRequired>,
): TableFactory<TTable, TRequired> {
  const tableName = getTableName(table);
  const columns = getTableColumns(table);
  const meta = { tableName, columns, config };
  const insertSchema = createInsertSchema(table);
  const selectSchema = createSelectSchema(table);
  const arbitrary: Arbitrary.Arbitrary<InferInsertModel<TTable>> =
    Arbitrary.schema(insertSchema);
  const decodeInsert = Schema.decodeUnknownSync(Schema.toType(insertSchema));
  const decodeRow = Schema.decodeUnknownSync(Schema.toType(selectSchema));

  const buildInsert = (
    context: FactoryContext,
    ...[overrides]: FactoryOverridesArgs<TTable, TRequired>
  ): InferInsertModel<TTable> =>
    decodeInsert(buildTableRecord(meta, context, "insert", overrides));

  const buildRow = (
    context: FactoryContext,
    ...[overrides]: FactoryOverridesArgs<TTable, TRequired>
  ): InferSelectModel<TTable> =>
    decodeRow(buildTableRecord(meta, context, "row", overrides));

  const buildMany = (
    context: FactoryContext,
    count: number,
    ...[overrides]: FactoryManyOverridesArgs<TTable, TRequired>
  ): Array<InferInsertModel<TTable>> =>
    Array.from({ length: count }, (_, index) =>
      decodeInsert(
        buildTableRecord(
          meta,
          context,
          "insert",
          typeof overrides === "function" ? overrides(index) : overrides,
        ),
      ),
    );

  const sampleEffect = (
    count = 5,
    seed?: string | number,
  ): Effect.Effect<
    ReadonlyArray<InferInsertModel<TTable>>,
    Arbitrary.SampleError
  > =>
    Arbitrary.sampleEffect(
      arbitrary,
      seed !== undefined ? { count, seed } : { count },
    );

  const insert = (
    context: FactoryContext,
    db: DrizzleInsertDb<TTable>,
    ...args: FactoryOverridesArgs<TTable, TRequired>
  ): Promise<InferSelectModel<TTable>> =>
    insertTableRow(table, tableName, db, buildInsert(context, ...args));

  const insertMany = async (
    context: FactoryContext,
    db: DrizzleInsertDb<TTable>,
    count: number,
    ...args: FactoryManyOverridesArgs<TTable, TRequired>
  ): Promise<Array<InferSelectModel<TTable>>> => {
    if (count <= 0) return [];
    const rows = buildMany(context, count, ...args);
    const inserted = await db.insert(table).values(rows).returning();
    return [...inserted];
  };

  const insertEffect = (
    context: FactoryContext,
    db: DrizzleInsertDb<TTable>,
    ...args: FactoryOverridesArgs<TTable, TRequired>
  ): Effect.Effect<InferSelectModel<TTable>, FactoryError> =>
    Effect.tryPromise({
      try: () => insert(context, db, ...args),
      catch: (cause) =>
        isFactoryError(cause)
          ? cause
          : new FactoryError({
              table: tableName,
              message:
                cause instanceof Error
                  ? cause.message
                  : `Failed to insert into "${tableName}"`,
              cause,
            }),
    });

  return {
    table,
    insertSchema,
    selectSchema,
    arbitrary,
    buildInsert,
    buildRow,
    buildMany,
    sampleEffect,
    insert,
    insertMany,
    insertEffect,
  };
}
