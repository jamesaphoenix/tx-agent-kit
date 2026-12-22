import * as Arbitrary from "effect/Arbitrary";
import { Effect, Schema } from "effect";
import {
  extractExtendedColumnType,
  getTableColumns,
  getTableName,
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

export { TEST_SENTRY_DSN, sentryReports } from "./sentry";

const BASE_EPOCH_MS = Date.UTC(2026, 0, 1, 0, 0, 0);

let factorySequence = 0;

/** Restarts the sequence behind every factory's ids and unique values. */
export function resetFactorySequence(start = 0): void {
  factorySequence = start;
}

/** Returns the next deterministic sequence integer (1-based). */
export function nextTestSeq(): number {
  factorySequence += 1;
  return factorySequence;
}

/** Returns a deterministic human-readable test identifier. */
export function nextTestId(prefix = "test"): string {
  const seq = nextTestSeq();
  return `${prefix}_${String(seq).padStart(6, "0")}`;
}

/** Returns a deterministic RFC 4122 v4-formatted UUID from a sequence integer. */
export function nextTestUuid(seq: number): string {
  const hex = Math.abs(Math.trunc(seq)).toString(16).padStart(12, "0").slice(-12);
  return `00000000-0000-4000-8000-${hex}`;
}

export class FactoryError extends Schema.TaggedError<FactoryError>()(
  "FactoryError",
  {
    table: Schema.String,
    message: Schema.String,
  },
) {}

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
    | ((seq: number) => Partial<InferInsertModel<TTable>>)
    | undefined;
  readonly rowDefaults?:
    | ((seq: number) => Partial<InferSelectModel<TTable>>)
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
    ...args: FactoryOverridesArgs<TTable, TRequired>
  ) => InferInsertModel<TTable>;
  readonly buildRow: (
    ...args: FactoryOverridesArgs<TTable, TRequired>
  ) => InferSelectModel<TTable>;
  readonly buildMany: (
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
    db: DrizzleInsertDb<TTable>,
    ...args: FactoryOverridesArgs<TTable, TRequired>
  ) => Promise<InferSelectModel<TTable>>;
  readonly insertMany: (
    db: DrizzleInsertDb<TTable>,
    count: number,
    ...args: FactoryManyOverridesArgs<TTable, TRequired>
  ) => Promise<Array<InferSelectModel<TTable>>>;
  readonly insertEffect: (
    db: DrizzleInsertDb<TTable>,
    ...args: FactoryOverridesArgs<TTable, TRequired>
  ) => Effect.Effect<InferSelectModel<TTable>, FactoryError>;
}

// A value destined for one column. Overrides and column defaults can be any
// column data, so built records are decoded with the table schema before use.
type ColumnData = AnyColumn["_"]["data"];

function readColumnStringLength(column: AnyColumn): number | undefined {
  const desc = Object.getOwnPropertyDescriptor(column, "length");
  return typeof desc?.value === "number" && desc.value > 0
    ? desc.value
    : undefined;
}

function readColumnGeneratedIdentity(column: AnyColumn): string | undefined {
  const desc = Object.getOwnPropertyDescriptor(column, "generatedIdentity");
  if (
    desc?.value !== null &&
    typeof desc?.value === "object" &&
    "type" in desc.value
  ) {
    const typeDesc = Object.getOwnPropertyDescriptor(desc.value, "type");
    return typeof typeDesc?.value === "string" ? typeDesc.value : undefined;
  }
  return undefined;
}

function clampString(value: string, maxLength: number | undefined): string {
  if (maxLength === undefined || value.length <= maxLength) return value;
  return value.slice(0, maxLength);
}

function isEpochTimestampName(key: string, sqlName: string): boolean {
  return /(?:At|Ms)$/.test(key) || /_(?:at|ms)$/.test(sqlName);
}

function synthesizeColumnValue(
  tableName: string,
  key: string,
  column: AnyColumn,
  seq: number,
  mode: "insert" | "row",
):
  | { readonly include: true; readonly value: ColumnData }
  | { readonly include: false } {
  // Nullable columns ALWAYS default to null unless explicitly overridden.
  // Never synthesize fake foreign keys for nullable *Id columns.
  if (!column.notNull) {
    return { include: true, value: null };
  }

  // GENERATED ALWAYS AS IDENTITY columns cannot be supplied on insert.
  if (mode === "insert" && readColumnGeneratedIdentity(column) === "always") {
    return { include: false };
  }

  // Static literal default declared on the column (not a SQL expression).
  if (
    column.hasDefault &&
    column.default !== undefined &&
    !(column.default instanceof SQL)
  ) {
    return { include: true, value: column.default };
  }

  // JS defaultFn declared on the column (e.g. $defaultFn); a SQL result is
  // treated like a SQL default and synthesised below.
  if (typeof column.defaultFn === "function") {
    const value = column.defaultFn();
    if (!(value instanceof SQL)) return { include: true, value };
  }

  const { type, constraint } = extractExtendedColumnType(column);
  const maxLength = readColumnStringLength(column);

  const [firstEnumValue] = column.enumValues ?? [];
  if (firstEnumValue !== undefined) {
    return { include: true, value: firstEnumValue };
  }

  if (type === "boolean" || column.columnType === "PgBoolean") {
    return { include: true, value: false };
  }

  if (type === "bigint") {
    return { include: true, value: BigInt(seq) };
  }

  if (type === "number") {
    if (constraint === "int8" || constraint === "uint8") {
      return { include: true, value: (seq % 100) + 1 };
    }
    if (constraint === "year") {
      return { include: true, value: 2026 };
    }
    if (isEpochTimestampName(key, column.name)) {
      return { include: true, value: BASE_EPOCH_MS + seq * 1000 };
    }
    return { include: true, value: seq };
  }

  if (type === "object") {
    if (constraint === "date") {
      return { include: true, value: new Date(BASE_EPOCH_MS + seq * 1000) };
    }
    if (constraint === "buffer") {
      return { include: true, value: new Uint8Array(0) };
    }
    return { include: true, value: {} };
  }

  if (type === "array") {
    return { include: true, value: [] };
  }

  if (type === "string") {
    if (constraint === "uuid" || column.columnType === "PgUUID") {
      return { include: true, value: nextTestUuid(seq) };
    }
    if (constraint === "binary") {
      return { include: true, value: "0" };
    }
    if (column.columnType === "PgDateString") {
      const date = new Date(BASE_EPOCH_MS + seq * 86_400_000);
      return { include: true, value: date.toISOString().slice(0, 10) };
    }
    if (column.columnType === "PgTimestampString") {
      return {
        include: true,
        value: new Date(BASE_EPOCH_MS + seq * 1000).toISOString(),
      };
    }
    const lowerKey = key.toLowerCase();
    const lowerName = column.name.toLowerCase();
    if (lowerKey.includes("email") || lowerName.includes("email")) {
      return {
        include: true,
        value: clampString(`test-${seq}@example.test`, maxLength),
      };
    }
    if (lowerKey.includes("url") || lowerName.includes("url")) {
      return {
        include: true,
        value: clampString(`https://example.test/${tableName}/${seq}`, maxLength),
      };
    }
    if (lowerKey.includes("slug") || lowerName.includes("slug")) {
      return {
        include: true,
        value: clampString(`${tableName}-${seq}`, maxLength),
      };
    }
    if (column.primary || key === "id" || key.endsWith("Id")) {
      return {
        include: true,
        value: clampString(
          `${tableName}_${key}_${String(seq).padStart(6, "0")}`,
          maxLength,
        ),
      };
    }
    return {
      include: true,
      value: clampString(`${key}_${seq}`, maxLength),
    };
  }

  return { include: true, value: `${key}_${seq}` };
}

function readDefinedProperty(
  source: object | undefined,
  key: string,
):
  | { readonly present: true; readonly value: ColumnData }
  | { readonly present: false } {
  if (source === undefined) return { present: false };
  const desc = Object.getOwnPropertyDescriptor(source, key);
  if (desc === undefined || desc.value === undefined) {
    return { present: false };
  }
  return { present: true, value: desc.value };
}

export function makeTableFactory<
  TTable extends Table,
  const TRequired extends keyof InferInsertModel<TTable> = never,
>(
  table: TTable,
  config?: TableFactoryConfig<TTable, TRequired>,
): TableFactory<TTable, TRequired> {
  const tableName = getTableName(table);
  const columns = getTableColumns(table);
  const insertSchema = createInsertSchema(table);
  const selectSchema = createSelectSchema(table);
  const arbitrary: Arbitrary.Arbitrary<InferInsertModel<TTable>> =
    Arbitrary.schema(insertSchema);
  const decodeInsert = Schema.decodeUnknownSync(Schema.toType(insertSchema));
  const decodeRow = Schema.decodeUnknownSync(Schema.toType(selectSchema));

  const buildRecord = (
    mode: "insert" | "row",
    overrides?: FactoryOverridesInput<TTable, TRequired>,
  ): Record<string, ColumnData> => {
    const seq = nextTestSeq();
    const configuredDefaults = config?.defaults?.(seq);
    const configuredRowDefaults =
      mode === "row" ? config?.rowDefaults?.(seq) : undefined;
    const record: Record<string, ColumnData> = {};

    for (const [key, column] of Object.entries(columns)) {
      const fromOverride = readDefinedProperty(overrides, key);
      if (fromOverride.present) {
        record[key] = fromOverride.value;
        continue;
      }
      const fromRowDefault = readDefinedProperty(configuredRowDefaults, key);
      if (fromRowDefault.present) {
        record[key] = fromRowDefault.value;
        continue;
      }
      const fromDefault = readDefinedProperty(configuredDefaults, key);
      if (fromDefault.present) {
        record[key] = fromDefault.value;
        continue;
      }
      const synthesized = synthesizeColumnValue(
        tableName,
        key,
        column,
        seq,
        mode,
      );
      if (synthesized.include) {
        record[key] = synthesized.value;
      }
    }

    return record;
  };

  const buildInsert = (
    ...args: FactoryOverridesArgs<TTable, TRequired>
  ): InferInsertModel<TTable> => {
    const overrides = args[0];
    return decodeInsert(buildRecord("insert", overrides));
  };

  const buildRow = (
    ...args: FactoryOverridesArgs<TTable, TRequired>
  ): InferSelectModel<TTable> => {
    const overrides = args[0];
    return decodeRow(buildRecord("row", overrides));
  };

  const buildMany = (
    count: number,
    ...args: FactoryManyOverridesArgs<TTable, TRequired>
  ): Array<InferInsertModel<TTable>> => {
    const overridesInput = args[0];
    const items: Array<InferInsertModel<TTable>> = [];
    for (let index = 0; index < count; index++) {
      const resolved =
        typeof overridesInput === "function"
          ? overridesInput(index)
          : overridesInput;
      items.push(decodeInsert(buildRecord("insert", resolved)));
    }
    return items;
  };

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

  const insert = async (
    db: DrizzleInsertDb<TTable>,
    ...args: FactoryOverridesArgs<TTable, TRequired>
  ): Promise<InferSelectModel<TTable>> => {
    const row = buildInsert(...args);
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

  const insertMany = async (
    db: DrizzleInsertDb<TTable>,
    count: number,
    ...args: FactoryManyOverridesArgs<TTable, TRequired>
  ): Promise<Array<InferSelectModel<TTable>>> => {
    if (count <= 0) return [];
    const rows = buildMany(count, ...args);
    const inserted = await db.insert(table).values(rows).returning();
    return [...inserted];
  };

  const insertEffect = (
    db: DrizzleInsertDb<TTable>,
    ...args: FactoryOverridesArgs<TTable, TRequired>
  ): Effect.Effect<InferSelectModel<TTable>, FactoryError> =>
    Effect.tryPromise({
      try: () => insert(db, ...args),
      catch: (cause) =>
        Schema.is(FactoryError)(cause)
          ? cause
          : new FactoryError({
              table: tableName,
              message:
                cause instanceof Error
                  ? cause.message
                  : `Failed to insert into "${tableName}"`,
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
