import { Effect, Schema, Struct } from "effect";
import { isReadonlyArray } from "./narrow";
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
  readonly PageSchema: typeof makePageSchema;
  readonly encodeCursor: (payload: CursorPayloadInput) => string;
  readonly decodeCursor: (
    token: string,
    expectedScopeHash: string,
  ) => Effect.Effect<CursorPayload, QueryError>;
  readonly toSearchParams: (
    input: ListQueryInputShape<SortKey, TFilters>,
  ) => URLSearchParams;
  readonly fromSearchParams: (
    params: URLSearchParams | string,
  ) => Effect.Effect<ListQueryInputShape<SortKey, TFilters>, QueryError>;
  readonly defaultInput: () => {
    readonly limit: number;
    readonly sortBy: SortKey;
    readonly sortOrder: SortDirection;
  };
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

function parseStrictInt(raw: string): number | undefined {
  if (!/^-?\d+$/.test(raw)) return undefined;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function parseStrictFinite(raw: string): number | undefined {
  if (raw.trim() === "") return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseStrictBoolean(raw: string): boolean | undefined {
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return undefined;
}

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

  const toSearchParams = (
    input: ListQueryInputShape<SortKey, TFilters>,
  ): URLSearchParams => {
    const params = new URLSearchParams();
    if (input.limit !== undefined) params.set("limit", String(input.limit));
    if (input.cursor !== undefined) params.set("cursor", input.cursor);
    if (input.afterId !== undefined) params.set("afterId", input.afterId);
    if (input.beforeId !== undefined) params.set("beforeId", input.beforeId);
    if (input.offset !== undefined) params.set("offset", String(input.offset));
    if (input.sortBy !== undefined) params.set("sortBy", input.sortBy);
    if (input.sortOrder !== undefined) params.set("sortOrder", input.sortOrder);
    if (input.sorts !== undefined && input.sorts.length > 0) {
      params.set(
        "sorts",
        input.sorts.map((s) => `${s.field}:${s.order}`).join(","),
      );
    }
    if (input.includeTotal !== undefined) {
      params.set("includeTotal", input.includeTotal ? "true" : "false");
    }
    if (input.filters !== undefined) {
      const filters: FilterInput = input.filters;
      const filterKeys = Object.keys(spec.filters).sort();
      for (const field of filterKeys) {
        if (!Object.hasOwn(filters, field)) continue;
        const value = filters[field];
        if (!value) continue;
        const opEntries = Object.entries(value).sort(([a], [b]) =>
          a < b ? -1 : a > b ? 1 : 0,
        );
        for (const [op, opVal] of opEntries) {
          if (opVal === undefined) continue;
          const paramKey = `filter.${field}.${op}`;
          if (Array.isArray(opVal)) {
            for (const item of opVal) {
              params.append(paramKey, String(item));
            }
          } else {
            params.set(paramKey, String(opVal));
          }
        }
      }
    }
    return params;
  };

  const fromSearchParams = (
    rawParams: URLSearchParams | string,
  ): Effect.Effect<ListQueryInputShape<SortKey, TFilters>, QueryError> =>
    Effect.gen(function* () {
      const params =
        typeof rawParams === "string"
          ? new URLSearchParams(rawParams)
          : rawParams;

      let limit: number | undefined;
      const rawLimit = params.get("limit");
      if (rawLimit !== null) {
        const parsed = parseStrictInt(rawLimit);
        if (parsed === undefined || parsed < 1 || parsed > maxLimit) {
          return yield* new QueryError({
            code: "INVALID_LIMIT",
            message: `Limit must be an integer between 1 and ${maxLimit}`,
          });
        }
        limit = parsed;
      }

      const rawCursor = params.get("cursor");
      const cursor = rawCursor !== null ? rawCursor : undefined;
      const rawAfterId = params.get("afterId");
      const afterId = rawAfterId !== null ? rawAfterId : undefined;
      const rawBeforeId = params.get("beforeId");
      const beforeId = rawBeforeId !== null ? rawBeforeId : undefined;

      let offset: number | undefined;
      const rawOffset = params.get("offset");
      if (rawOffset !== null) {
        const parsed = parseStrictInt(rawOffset);
        if (parsed === undefined || parsed < 0 || parsed > maxOffset) {
          return yield* new QueryError({
            code: "OFFSET_TOO_LARGE",
            message: `Offset must be an integer between 0 and ${maxOffset}`,
          });
        }
        offset = parsed;
      }

      const hasCursor = cursor !== undefined;
      const hasOffset = offset !== undefined;
      const hasAfterId = afterId !== undefined;
      const hasBeforeId = beforeId !== undefined;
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

      let sortBy: SortKey | undefined;
      const rawSortBy = params.get("sortBy");
      if (rawSortBy !== null) {
        sortBy = findOneOf(sortableList, rawSortBy);
        if (sortBy === undefined) {
          return yield* new QueryError({
            code: "INVALID_SORT",
            message: `Field "${rawSortBy}" is not sortable`,
          });
        }
      }

      let sortOrder: SortDirection | undefined;
      const rawSortOrder = params.get("sortOrder");
      if (rawSortOrder !== null) {
        if (rawSortOrder !== "asc" && rawSortOrder !== "desc") {
          return yield* new QueryError({
            code: "INVALID_SORT",
            message: `Sort order "${rawSortOrder}" must be "asc" or "desc"`,
          });
        }
        sortOrder = rawSortOrder;
      }

      let sorts: Array<SortSpec<SortKey>> | undefined;
      const rawSorts = params.get("sorts");
      if (rawSorts !== null && rawSorts.length > 0) {
        const parts = rawSorts.split(",");
        if (parts.length > MAX_SORTS) {
          return yield* new QueryError({
            code: "INVALID_SORT",
            message: `At most ${MAX_SORTS} sort fields are allowed`,
          });
        }
        const parsedSorts: Array<SortSpec<SortKey>> = [];
        for (const part of parts) {
          const colonIdx = part.indexOf(":");
          if (colonIdx <= 0 || colonIdx !== part.lastIndexOf(":")) {
            return yield* new QueryError({
              code: "INVALID_SORT",
              message: `Invalid sort entry "${part}", expected "field:asc" or "field:desc"`,
            });
          }
          const rawField = part.slice(0, colonIdx);
          const field = findOneOf(sortableList, rawField);
          const order = part.slice(colonIdx + 1);
          if (field === undefined) {
            return yield* new QueryError({
              code: "INVALID_SORT",
              message: `Field "${rawField}" is not sortable`,
            });
          }
          if (order !== "asc" && order !== "desc") {
            return yield* new QueryError({
              code: "INVALID_SORT",
              message: `Sort order "${order}" must be "asc" or "desc"`,
            });
          }
          parsedSorts.push({ field, order });
        }
        sorts = parsedSorts;
      }

      let includeTotal: boolean | undefined;
      const rawIncludeTotal = params.get("includeTotal");
      if (rawIncludeTotal !== null) {
        const parsed = parseStrictBoolean(rawIncludeTotal);
        if (parsed === undefined) {
          return yield* new QueryError({
            code: "INVALID_FILTER",
            message: `includeTotal "${rawIncludeTotal}" must be a boolean`,
          });
        }
        includeTotal = parsed;
      }

      const rawFilterGroups = new Map<string, Map<string, Array<string>>>();
      for (const [paramKey, paramValue] of params.entries()) {
        if (!paramKey.startsWith("filter.")) continue;
        const rest = paramKey.slice("filter.".length);
        const dotIdx = rest.indexOf(".");
        if (dotIdx <= 0 || dotIdx === rest.length - 1) {
          return yield* new QueryError({
            code: "INVALID_FILTER",
            message: `Invalid filter parameter "${paramKey}"`,
          });
        }
        const field = rest.slice(0, dotIdx);
        const op = rest.slice(dotIdx + 1);
        if (!Object.hasOwn(spec.filters, field)) {
          return yield* new QueryError({
            code: "INVALID_FILTER",
            message: `Filter field "${field}" is not supported`,
          });
        }
        let opMap = rawFilterGroups.get(field);
        if (!opMap) {
          opMap = new Map<string, Array<string>>();
          rawFilterGroups.set(field, opMap);
        }
        let values = opMap.get(op);
        if (!values) {
          values = [];
          opMap.set(op, values);
        }
        values.push(paramValue);
      }

      let parsedFilters: Record<string, Record<string, ScopeJson>> | undefined;
      if (rawFilterGroups.size > 0) {
        parsedFilters = {};
        for (const [field, opMap] of rawFilterGroups.entries()) {
          if (!Object.hasOwn(spec.filters, field)) {
            return yield* new QueryError({
              code: "INVALID_FILTER",
              message: `Filter field "${field}" is not supported`,
            });
          }
          const fieldSpec: FilterFieldSpec = spec.filters[field];
          const fieldObj: Record<string, ScopeJson> = {};
          for (const [op, rawValues] of opMap.entries()) {
            const first = rawValues[0];
            if (fieldSpec.kind === "text") {
              if (op === "eq" || op === "contains" || op === "startsWith") {
                setOwnProperty(fieldObj, op, first);
              } else if (op === "in") {
                if (rawValues.length > MAX_FILTER_IN_ITEMS) {
                  return yield* new QueryError({
                    code: "INVALID_FILTER",
                    message: `Filter "${field}.in" exceeds maximum of ${MAX_FILTER_IN_ITEMS} items`,
                  });
                }
                setOwnProperty(fieldObj, "in", rawValues);
              } else {
                return yield* new QueryError({
                  code: "INVALID_FILTER",
                  message: `Operator "${op}" is not valid for text filter "${field}"`,
                });
              }
            } else if (fieldSpec.kind === "number") {
              if (
                op === "eq" ||
                op === "gt" ||
                op === "gte" ||
                op === "lt" ||
                op === "lte"
              ) {
                const n = parseStrictFinite(first);
                if (n === undefined) {
                  return yield* new QueryError({
                    code: "INVALID_FILTER",
                    message: `Filter "${field}.${op}" requires a finite number`,
                  });
                }
                setOwnProperty(fieldObj, op, n);
              } else if (op === "in") {
                if (rawValues.length > MAX_FILTER_IN_ITEMS) {
                  return yield* new QueryError({
                    code: "INVALID_FILTER",
                    message: `Filter "${field}.in" exceeds maximum of ${MAX_FILTER_IN_ITEMS} items`,
                  });
                }
                const nums: Array<number> = [];
                for (const item of rawValues) {
                  const n = parseStrictFinite(item);
                  if (n === undefined) {
                    return yield* new QueryError({
                      code: "INVALID_FILTER",
                      message: `Filter "${field}.in" contains a non-finite number`,
                    });
                  }
                  nums.push(n);
                }
                setOwnProperty(fieldObj, "in", nums);
              } else {
                return yield* new QueryError({
                  code: "INVALID_FILTER",
                  message: `Operator "${op}" is not valid for number filter "${field}"`,
                });
              }
            } else if (fieldSpec.kind === "boolean") {
              if (op === "eq") {
                const b = parseStrictBoolean(first);
                if (b === undefined) {
                  return yield* new QueryError({
                    code: "INVALID_FILTER",
                    message: `Filter "${field}.eq" requires a boolean`,
                  });
                }
                setOwnProperty(fieldObj, "eq", b);
              } else {
                return yield* new QueryError({
                  code: "INVALID_FILTER",
                  message: `Operator "${op}" is not valid for boolean filter "${field}"`,
                });
              }
            } else if (fieldSpec.kind === "enum") {
              const allowed = new Set<string>(fieldSpec.values);
              if (op === "eq") {
                if (!allowed.has(first)) {
                  return yield* new QueryError({
                    code: "INVALID_FILTER",
                    message: `Filter "${field}.eq" value "${first}" is not allowed`,
                  });
                }
                setOwnProperty(fieldObj, "eq", first);
              } else if (op === "in") {
                if (rawValues.length > MAX_FILTER_IN_ITEMS) {
                  return yield* new QueryError({
                    code: "INVALID_FILTER",
                    message: `Filter "${field}.in" exceeds maximum of ${MAX_FILTER_IN_ITEMS} items`,
                  });
                }
                for (const item of rawValues) {
                  if (!allowed.has(item)) {
                    return yield* new QueryError({
                      code: "INVALID_FILTER",
                      message: `Filter "${field}.in" value "${item}" is not allowed`,
                    });
                  }
                }
                setOwnProperty(fieldObj, "in", rawValues);
              } else {
                return yield* new QueryError({
                  code: "INVALID_FILTER",
                  message: `Operator "${op}" is not valid for enum filter "${field}"`,
                });
              }
            } else if (fieldSpec.kind === "date") {
              if (
                op === "eq" ||
                op === "gt" ||
                op === "gte" ||
                op === "lt" ||
                op === "lte"
              ) {
                if (!isValidIsoDateString(first)) {
                  return yield* new QueryError({
                    code: "INVALID_FILTER",
                    message: `Filter "${field}.${op}" requires a valid ISO 8601 date string`,
                  });
                }
                setOwnProperty(fieldObj, op, first);
              } else {
                return yield* new QueryError({
                  code: "INVALID_FILTER",
                  message: `Operator "${op}" is not valid for date filter "${field}"`,
                });
              }
            } else {
              return yield* new QueryError({
                code: "INVALID_FILTER",
                message: `Filter field "${field}" is not supported`,
              });
            }
          }
          setOwnProperty(parsedFilters, field, fieldObj);
        }
      }

      const result: {
        limit?: number;
        cursor?: string;
        afterId?: string;
        beforeId?: string;
        offset?: number;
        sortBy?: SortKey;
        sortOrder?: SortDirection;
        sorts?: ReadonlyArray<SortSpec<SortKey>>;
        filters?: FilterValues<TFilters>;
        includeTotal?: boolean;
      } = {};
      if (limit !== undefined) result.limit = limit;
      if (cursor !== undefined) result.cursor = cursor;
      if (afterId !== undefined) result.afterId = afterId;
      if (beforeId !== undefined) result.beforeId = beforeId;
      if (offset !== undefined) result.offset = offset;
      if (sortBy !== undefined) result.sortBy = sortBy;
      if (sortOrder !== undefined) result.sortOrder = sortOrder;
      if (sorts !== undefined) result.sorts = sorts;
      if (parsedFilters !== undefined) {
        // The checks above already enforce every rule in filtersSchema; decoding
        // proves the typed shape rather than asserting it.
        result.filters = yield* Schema.decodeUnknownEffect(filtersSchema)(
          parsedFilters,
        ).pipe(
          Effect.mapError(
            () =>
              new QueryError({
                code: "INVALID_FILTER",
                message: "Filter parameters are invalid",
              }),
          ),
        );
      }
      if (includeTotal !== undefined) result.includeTotal = includeTotal;
      return result;
    });

  return {
    name: spec.name,
    defaultLimit,
    maxLimit,
    maxOffset,
    defaultSort: spec.defaultSort,
    sortable: sortableList,
    filters: spec.filters,
    InputSchema,
    PageSchema: makePageSchema,
    encodeCursor,
    decodeCursor,
    toSearchParams,
    fromSearchParams,
    defaultInput: () => ({
      limit: defaultLimit,
      sortBy: spec.defaultSort.field,
      sortOrder: spec.defaultSort.order,
    }),
  };
}
