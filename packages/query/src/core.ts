import { Effect, Schema, SchemaTransformation, Struct } from "effect";
import { isJsonObject, isReadonlyArray } from "./narrow";
import type {} from "effect/http-api";

export const MAX_FILTER_IN_ITEMS = 100;
export const MAX_SORTS = 4;
export const MAX_CURSOR_LENGTH = 8192;
export const DEFAULT_LIMIT = 25;
export const DEFAULT_MAX_LIMIT = 100;
export const DEFAULT_MAX_OFFSET = 10000;

export const QueryErrorCode = Schema.Literals([
  "INVALID_CURSOR",
  "CURSOR_SCOPE_MISMATCH",
  "OFFSET_TOO_LARGE",
  "INVALID_SORT",
  "INVALID_FILTER",
  "INVALID_LIMIT",
  "CONFLICTING_PAGINATION",
]);

export type QueryErrorCodeType = typeof QueryErrorCode.Type;

export class QueryError extends Schema.TaggedError<QueryError>()(
  "QueryError",
  {
    code: QueryErrorCode,
    message: Schema.String,
  },
  { httpApiStatus: 400 },
) {
  readonly httpApiStatus = 400 as const;
}

export class QueryExecutionError extends Schema.TaggedError<QueryExecutionError>()(
  "QueryExecutionError",
  {
    message: Schema.String,
  },
  { httpApiStatus: 503 },
) {
  readonly httpApiStatus = 503 as const;
}

export const SortOrder = Schema.Literals(["asc", "desc"]);
export type SortDirection = typeof SortOrder.Type;

export const CursorDirectionSchema = Schema.Literals(["forward", "backward"]);
export type CursorDirection = typeof CursorDirectionSchema.Type;

export const CursorScalarSchema = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
  Schema.Null,
]);
export type CursorScalar = typeof CursorScalarSchema.Type;

export interface CursorPayload {
  readonly version: 1;
  readonly scopeHash: string;
  readonly direction: CursorDirection;
  readonly values: ReadonlyArray<CursorScalar>;
  readonly id: string | number;
}

export interface CursorPayloadInput {
  readonly version?: 1 | undefined;
  readonly scopeHash: string;
  readonly direction: CursorDirection;
  readonly values: ReadonlyArray<CursorScalar>;
  readonly id: string | number;
}

export const CursorPayloadSchema = Schema.Struct({
  version: Schema.Literal(1),
  scopeHash: Schema.String,
  direction: CursorDirectionSchema,
  values: Schema.Array(CursorScalarSchema),
  id: Schema.Union([Schema.String, Schema.Finite]),
});

const WireCursorSchema = Schema.Struct({
  version: Schema.Literal(1),
  scopeHash: Schema.String,
  direction: CursorDirectionSchema,
  values: Schema.Array(CursorScalarSchema),
  id: Schema.Union([Schema.String, Schema.Finite]),
  checksum: Schema.String,
});

const ISO_DATE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

export function isValidIsoDateString(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return false;
  }
  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] !== undefined ? Number(match[6]) : 0;
    if (hour > 23 || minute > 59 || second > 59) return false;
  }
  return !Number.isNaN(Date.parse(value));
}

export const IsoDateStringSchema = Schema.String.check(
  Schema.makeFilter(isValidIsoDateString, {
    title: "IsoDateString",
    description: "An ISO 8601 date or timestamp string",
  }),
);

export const TextFilterSchema = Schema.Struct({
  eq: Schema.optional(Schema.String),
  contains: Schema.optional(Schema.String),
  startsWith: Schema.optional(Schema.String),
  in: Schema.optional(
    Schema.Array(Schema.String).check(Schema.isMaxLength(MAX_FILTER_IN_ITEMS)),
  ),
});
export type TextFilterValue = typeof TextFilterSchema.Type;

export const NumberFilterSchema = Schema.Struct({
  eq: Schema.optional(Schema.Finite),
  gt: Schema.optional(Schema.Finite),
  gte: Schema.optional(Schema.Finite),
  lt: Schema.optional(Schema.Finite),
  lte: Schema.optional(Schema.Finite),
  in: Schema.optional(
    Schema.Array(Schema.Finite).check(Schema.isMaxLength(MAX_FILTER_IN_ITEMS)),
  ),
});
export type NumberFilterValue = typeof NumberFilterSchema.Type;

export const BooleanFilterSchema = Schema.Struct({
  eq: Schema.optional(Schema.Boolean),
});

/** For a column that can be empty: `isNull: true` finds the rows without a value. */
export const NullableFilterSchema = Schema.Struct({
  isNull: Schema.optional(Schema.Boolean),
});

export const DateFilterSchema = Schema.Struct({
  eq: Schema.optional(IsoDateStringSchema),
  gt: Schema.optional(IsoDateStringSchema),
  gte: Schema.optional(IsoDateStringSchema),
  lt: Schema.optional(IsoDateStringSchema),
  lte: Schema.optional(IsoDateStringSchema),
});
export type DateFilterValue = typeof DateFilterSchema.Type;

function makeEnumFilterSchema<
  const Values extends readonly [string, ...string[]],
>(values: Values) {
  const literalSchema = Schema.Literals(values);
  return Schema.Struct({
    eq: Schema.optional(literalSchema),
    in: Schema.optional(
      Schema.Array(literalSchema).check(Schema.isMaxLength(MAX_FILTER_IN_ITEMS)),
    ),
  });
}

export type EnumFilterSchema<Values extends readonly [string, ...string[]]> =
  ReturnType<typeof makeEnumFilterSchema<Values>>;

export interface TextFilterSpec {
  readonly kind: "text";
  readonly schema: typeof TextFilterSchema;
}

export interface NumberFilterSpec {
  readonly kind: "number";
  readonly schema: typeof NumberFilterSchema;
}

export interface BooleanFilterSpec {
  readonly kind: "boolean";
  readonly schema: typeof BooleanFilterSchema;
}

export interface NullableFilterSpec {
  readonly kind: "nullable";
  readonly schema: typeof NullableFilterSchema;
}

export interface EnumFilterSpec<
  Values extends readonly [string, ...string[]] = readonly [string, ...string[]],
> {
  readonly kind: "enum";
  readonly values: Values;
  readonly schema: EnumFilterSchema<Values>;
}

export interface DateFilterSpec {
  readonly kind: "date";
  readonly schema: typeof DateFilterSchema;
}

export type FilterFieldSpec =
  | TextFilterSpec
  | NumberFilterSpec
  | BooleanFilterSpec
  | NullableFilterSpec
  | EnumFilterSpec<readonly [string, ...string[]]>
  | DateFilterSpec;

export type FilterSpecRecord = Readonly<Record<string, FilterFieldSpec>>;

type FilterSchemaFields<TFilters extends FilterSpecRecord> = {
  readonly [K in keyof TFilters]: Schema.optional<TFilters[K]["schema"]>;
};

/** Filter input, derived from the filter schemas so a decode proves the type. */
export type FilterValues<TFilters extends FilterSpecRecord> =
  Schema.Struct<FilterSchemaFields<TFilters>>["Type"];

export const Filter = {
  text: (): TextFilterSpec => ({
    kind: "text",
    schema: TextFilterSchema,
  }),
  number: (): NumberFilterSpec => ({
    kind: "number",
    schema: NumberFilterSchema,
  }),
  boolean: (): BooleanFilterSpec => ({
    kind: "boolean",
    schema: BooleanFilterSchema,
  }),
  nullable: (): NullableFilterSpec => ({
    kind: "nullable",
    schema: NullableFilterSchema,
  }),
  enum: <const Values extends readonly [string, ...string[]]>(
    values: Values,
  ): EnumFilterSpec<Values> => ({
    kind: "enum",
    values,
    schema: makeEnumFilterSchema(values),
  }),
  date: (): DateFilterSpec => ({
    kind: "date",
    schema: DateFilterSchema,
  }),
} as const;

export type ScopePrimitive = string | number | boolean | null | undefined;
export type ScopeJson =
  | ScopePrimitive
  | ReadonlyArray<ScopeJson>
  | { readonly [key: string]: ScopeJson };
export type ScopeHashInput =
  | ReadonlyArray<ScopeJson>
  | { readonly [key: string]: ScopeJson };

function canonicalizeScopeValue(value: ScopeJson): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : "null";
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (isReadonlyArray(value)) {
    const items: Array<string> = [];
    for (let i = 0; i < value.length; i++) {
      items.push(canonicalizeScopeValue(value[i]));
    }
    return `[${items.join(",")}]`;
  }
  const entries = Object.entries(value)
    .filter((entry) => entry[1] !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const pairs: Array<string> = [];
  for (const [k, v] of entries) {
    pairs.push(`${JSON.stringify(k)}:${canonicalizeScopeValue(v)}`);
  }
  return `{${pairs.join(",")}}`;
}

const FNV1A_64_OFFSET = 0xcbf29ce484222325n;
const FNV1A_64_PRIME = 0x100000001b3n;
const FNV1A_64_MASK = 0xffffffffffffffffn;

/**
 * Deterministic, synchronous, pure-JS FNV-1a 64-bit hex hash.
 * Safe in browsers and Node.js.
 */
export function scopeHash(parts: ScopeHashInput): string {
  const canonical = canonicalizeScopeValue(parts);
  const bytes = new TextEncoder().encode(canonical);
  let hash = FNV1A_64_OFFSET;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV1A_64_PRIME) & FNV1A_64_MASK;
  }
  return hash.toString(16).padStart(16, "0");
}

const BASE64_CHUNK_SIZE = 8192;
const BASE64URL_RE = /^[A-Za-z0-9_-]*$/;

/** Browser-safe UTF-8 string to base64url encoder using Web APIs and chunked char conversion. */
export function encodeBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  if (bytes.length === 0) return "";
  const chunks: Array<string> = [];
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
    let chunk = "";
    for (const byte of bytes.subarray(offset, offset + BASE64_CHUNK_SIZE)) {
      chunk += String.fromCharCode(byte);
    }
    chunks.push(chunk);
  }
  return btoa(chunks.join(""))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/** Browser-safe base64url to UTF-8 string decoder returning typed QueryError failures. */
export function decodeBase64Url(
  token: string,
): Effect.Effect<string, QueryError> {
  if (!BASE64URL_RE.test(token) || token.length % 4 === 1) {
    return Effect.fail(
      new QueryError({
        code: "INVALID_CURSOR",
        message: "Cursor token is not valid base64url",
      }),
    );
  }
  return Effect.try({
    try: () => {
      if (token.length === 0) return "";
      const padded =
        token.replace(/-/g, "+").replace(/_/g, "/") +
        "=".repeat((4 - (token.length % 4)) % 4);
      const binary = atob(padded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    },
    catch: () =>
      new QueryError({
        code: "INVALID_CURSOR",
        message: "Cursor token could not be decoded as UTF-8",
      }),
  });
}

function cursorChecksum(payload: CursorPayload): string {
  return scopeHash([
    "tx-query-cursor-v1",
    payload.scopeHash,
    payload.direction,
    payload.values,
    payload.id,
  ]);
}

export function encodeCursor(payload: CursorPayloadInput): string {
  const normalized: CursorPayload = {
    version: 1,
    scopeHash: payload.scopeHash,
    direction: payload.direction,
    values: [...payload.values],
    id: payload.id,
  };
  const wire = {
    ...normalized,
    checksum: cursorChecksum(normalized),
  };
  return encodeBase64Url(JSON.stringify(wire));
}

const decodeJsonText = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));

export function decodeCursor(
  token: string,
  expectedScopeHash: string,
): Effect.Effect<CursorPayload, QueryError> {
  return Effect.gen(function* () {
    if (token.length === 0 || token.length > MAX_CURSOR_LENGTH) {
      return yield* new QueryError({
        code: "INVALID_CURSOR",
        message: "Cursor token length is invalid",
      });
    }
    const jsonText = yield* decodeBase64Url(token);
    const parsed = yield* decodeJsonText(jsonText).pipe(
      Effect.mapError(
        () =>
          new QueryError({
            code: "INVALID_CURSOR",
            message: "Cursor token does not contain valid JSON",
          }),
      ),
    );
    const decoded = yield* Schema.decodeUnknownEffect(WireCursorSchema)(
      parsed,
    ).pipe(
      Effect.mapError(
        () =>
          new QueryError({
            code: "INVALID_CURSOR",
            message: "Cursor payload structure is invalid",
          }),
      ),
    );
    const payload: CursorPayload = {
      version: decoded.version,
      scopeHash: decoded.scopeHash,
      direction: decoded.direction,
      values: decoded.values,
      id: decoded.id,
    };
    const expectedChecksum = cursorChecksum(payload);
    if (decoded.checksum !== expectedChecksum) {
      return yield* new QueryError({
        code: "INVALID_CURSOR",
        message: "Cursor integrity check failed",
      });
    }
    if (payload.scopeHash !== expectedScopeHash) {
      return yield* new QueryError({
        code: "CURSOR_SCOPE_MISMATCH",
        message:
          "Cursor does not match the current query scope, sort, or filters",
      });
    }
    return payload;
  });
}

export interface SortSpec<SortKey extends string> {
  readonly field: SortKey;
  readonly order: SortDirection;
}

export interface ListQuerySpec<
  SortKey extends string,
  TFilters extends FilterSpecRecord = Readonly<Record<string, never>>,
> {
  readonly name: string;
  readonly defaultLimit?: number | undefined;
  readonly maxLimit?: number | undefined;
  readonly maxOffset?: number | undefined;
  readonly defaultSort: SortSpec<SortKey>;
  readonly sortable: ReadonlyArray<SortKey>;
  readonly filters: TFilters;
}

export interface ListPage<Item> {
  readonly items: ReadonlyArray<Item>;
  readonly nextCursor: string | null;
  readonly prevCursor: string | null;
  readonly hasMore: boolean;
  readonly total?: number | null | undefined;
  readonly limit: number;
}

export interface ListQueryInputShape<
  SortKey extends string,
  TFilters extends FilterSpecRecord,
> {
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  readonly afterId?: string | undefined;
  readonly beforeId?: string | undefined;
  readonly offset?: number | undefined;
  readonly sortBy?: SortKey | undefined;
  readonly sortOrder?: SortDirection | undefined;
  readonly sorts?: ReadonlyArray<SortSpec<SortKey>> | undefined;
  readonly filters?: FilterValues<TFilters> | undefined;
  readonly includeTotal?: boolean | undefined;
}

interface OptionalFilterSchema extends Struct.Lambda {
  <Spec extends FilterFieldSpec>(spec: Spec): Schema.optional<Spec["schema"]>;
  readonly "~lambda.out": this["~lambda.in"] extends FilterFieldSpec
    ? Schema.optional<this["~lambda.in"]["schema"]>
    : never;
}

const optionalFilterSchema = Struct.lambda<OptionalFilterSchema>((spec) =>
  Schema.optional(spec.schema),
);

/** The value `record` itself holds under `key`; inherited names such as `toString` are absent. */
export function ownValue<V>(
  record: Readonly<Record<string, V>>,
  key: string,
): V | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** The member of `values` equal to `value`, for parsing untyped strings into a literal union. */
export function findOneOf<const T extends string>(
  values: ReadonlyArray<T>,
  value: string,
): T | undefined {
  return values.find((candidate) => candidate === value);
}

export function makePageSchema<ItemSchema extends Schema.Top>(
  itemSchema: ItemSchema,
) {
  return Schema.Struct({
    items: Schema.Array(itemSchema),
    nextCursor: Schema.NullOr(Schema.String),
    prevCursor: Schema.NullOr(Schema.String),
    hasMore: Schema.Boolean,
    total: Schema.optional(Schema.NullOr(Schema.Number)),
    limit: Schema.Number,
  });
}

export interface ListQueryDefinition<
  SortKey extends string,
  TFilters extends FilterSpecRecord,
> {
  readonly name: string;
  readonly defaultLimit: number;
  readonly maxLimit: number;
  readonly maxOffset: number;
  readonly defaultSort: SortSpec<SortKey>;
  readonly sortable: ReadonlyArray<SortKey>;
  readonly filters: TFilters;
  readonly InputSchema: Schema.Struct<{
    readonly limit: Schema.optional<Schema.Int>;
    readonly cursor: Schema.optional<Schema.String>;
    readonly afterId: Schema.optional<Schema.String>;
    readonly beforeId: Schema.optional<Schema.String>;
    readonly offset: Schema.optional<Schema.Int>;
    readonly sortBy: Schema.optional<Schema.Literals<ReadonlyArray<SortKey>>>;
    readonly sortOrder: Schema.optional<typeof SortOrder>;
    readonly sorts: Schema.optional<
      Schema.$Array<
        Schema.Struct<{
          readonly field: Schema.Literals<ReadonlyArray<SortKey>>;
          readonly order: typeof SortOrder;
        }>
      >
    >;
    readonly filters: Schema.optional<
      Schema.Struct<FilterSchemaFields<TFilters>>
    >;
    readonly includeTotal: Schema.optional<Schema.Boolean>;
  }>;
  /** The same input as query string fields, such as `limit=5&filter.status.eq=open`. */
  readonly QuerySchema: Schema.Codec<ListQueryInputShape<SortKey, TFilters>, QueryFields>;
}

export type ListQueryInput<Def> =
  Def extends ListQueryDefinition<infer SortKey, infer TFilters>
    ? ListQueryInputShape<SortKey, TFilters>
    : never;

function setOwnProperty<T extends object, V>(
  target: T,
  key: string,
  value: V,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

type FilterOperand = string | number | boolean | ReadonlyArray<string | number>;
type FilterInput = {
  readonly [field: string]:
    | { readonly [op: string]: FilterOperand | undefined }
    | undefined;
};

export function canonicalizeFilters(
  specs: FilterSpecRecord,
  filters: FilterInput | undefined,
): Record<string, Record<string, ScopeJson>> {
  const result: Record<string, Record<string, ScopeJson>> = {};
  if (!filters) return result;
  const specKeys = Object.keys(specs).sort();
  for (const key of specKeys) {
    if (!Object.hasOwn(filters, key)) continue;
    const rawFilter = filters[key];
    if (!rawFilter) continue;
    const normalizedOps: Record<string, ScopeJson> = {};
    const ops = Object.entries(rawFilter).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    for (const [op, val] of ops) {
      if (val === undefined) continue;
      setOwnProperty(normalizedOps, op, isReadonlyArray(val) ? [...val] : val);
    }
    if (Object.keys(normalizedOps).length > 0) {
      setOwnProperty(result, key, normalizedOps);
    }
  }
  return result;
}

/** Fields by name, either as JSON or as a query string holds them. One left out may be undefined. */
export interface QueryFields {
  readonly [name: string]: Schema.Json | QueryFields | undefined;
}
const QueryFields: Schema.Codec<QueryFields> = Schema.Record(
  Schema.String,
  Schema.UndefinedOr(Schema.Union([Schema.Json, Schema.suspend(() => QueryFields)])),
);

const entriesOf = (value: QueryFields[string]) =>
  typeof value === "object" && value !== null && !isReadonlyArray(value)
    ? Object.entries(value)
    : [];

/**
 * A list input as query string fields: `filters` becomes `filter.<field>.<op>` and `sorts` becomes
 * `<field>:<order>,...`. Everything else keeps its name and value.
 */
export function toQueryFields({ filters, sorts, ...input }: QueryFields): QueryFields {
  const fields: Record<string, QueryFields[string]> = { ...input };
  for (const [field, operations] of entriesOf(filters)) {
    for (const [op, value] of entriesOf(operations)) {
      fields[`filter.${field}.${op}`] = value;
    }
  }
  if (sorts !== undefined) {
    fields.sorts = isReadonlyArray(sorts)
      ? sorts.map((sort) => (isJsonObject(sort) ? [sort.field, sort.order].join(":") : sort)).join(",")
      : sorts;
  }
  return fields;
}

const FILTER_PARAMETER = /^filter\.([^.]+)\.([^.]+)$/;

/** Undoes `toQueryFields`. The caller checks the result, such as whether a sort field exists. */
function fromQueryFields(fields: QueryFields): QueryFields {
  const input: Record<string, QueryFields[string]> = {};
  const filters: Record<string, QueryFields> = {};
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const [, field, op] = FILTER_PARAMETER.exec(name) ?? [];
    if (field !== undefined && op !== undefined) {
      filters[field] = { ...ownValue(filters, field), [op]: value };
    } else if (name === "sorts" && typeof value === "string") {
      input.sorts = value.split(",").map((sort) => {
        const [sortField, ...order] = sort.split(":");
        return { field: sortField, order: order.join(":") };
      });
    } else {
      input[name] = value;
    }
  }
  return Object.keys(filters).length > 0 ? { ...input, filters } : input;
}

/** Reads a list from its first page to its last, for the few places that need every row. */
export const readEveryPage = <Item, E, R>(
  readPage: (paging: {
    readonly limit: number;
    readonly cursor?: string;
  }) => Effect.Effect<
    { readonly items: readonly Item[]; readonly nextCursor: string | null },
    E,
    R
  >,
): Effect.Effect<readonly Item[], E, R> =>
  Effect.gen(function* () {
    const paging = { limit: DEFAULT_MAX_LIMIT };
    let page = yield* readPage(paging);
    const items = [...page.items];
    while (page.nextCursor !== null) {
      page = yield* readPage({ ...paging, cursor: page.nextCursor });
      items.push(...page.items);
    }
    return items;
  });

export function defineListQuery<
  const SortKey extends string,
  const TFilters extends FilterSpecRecord = Readonly<Record<string, never>>,
>(
  spec: ListQuerySpec<SortKey, TFilters>,
): ListQueryDefinition<SortKey, TFilters> {
  const defaultLimit = spec.defaultLimit ?? DEFAULT_LIMIT;
  const maxLimit = spec.maxLimit ?? DEFAULT_MAX_LIMIT;
  const maxOffset = spec.maxOffset ?? DEFAULT_MAX_OFFSET;
  const sortableList = [...spec.sortable];

  const sortFieldSchema = Schema.Literals(sortableList);
  const sortItemSchema = Schema.Struct({
    field: sortFieldSchema,
    order: SortOrder,
  });

  const filtersSchema: Schema.Struct<FilterSchemaFields<TFilters>> =
    Schema.Struct(Struct.map(spec.filters, optionalFilterSchema));

  const InputSchema = Schema.Struct({
    limit: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: maxLimit })),
    ),
    cursor: Schema.optional(Schema.String),
    afterId: Schema.optional(Schema.String),
    beforeId: Schema.optional(Schema.String),
    offset: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: maxOffset })),
    ),
    sortBy: Schema.optional(sortFieldSchema),
    sortOrder: Schema.optional(SortOrder),
    sorts: Schema.optional(
      Schema.Array(sortItemSchema).check(Schema.isMaxLength(MAX_SORTS)),
    ),
    filters: Schema.optional(filtersSchema),
    includeTotal: Schema.optional(Schema.Boolean),
  });

  const { sorts: _sorts, filters: _filters, ...paging } = InputSchema.fields;
  const QuerySchema = Schema.Struct({
    ...paging,
    sorts: Schema.optional(
      Schema.String.annotate({ description: "field:asc or field:desc, separated by commas" }),
    ),
    ...Object.fromEntries(
      Object.entries(spec.filters).flatMap(([field, { schema }]) =>
        Object.entries(schema.fields).map(([op, value]) => [`filter.${field}.${op}`, value]),
      ),
    ),
  }).pipe(
    Schema.decodeTo(
      QueryFields,
      SchemaTransformation.transform({ decode: fromQueryFields, encode: toQueryFields }),
    ),
    Schema.decodeTo(InputSchema),
  );

  return {
    name: spec.name,
    defaultLimit,
    maxLimit,
    maxOffset,
    defaultSort: spec.defaultSort,
    sortable: sortableList,
    filters: spec.filters,
    InputSchema,
    QuerySchema,
  };
}
