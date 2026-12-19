import {
  DEFAULT_LIMIT,
  defineListQuery,
  Filter,
  type CursorScalar,
  type QueryError,
  type SortDirection,
} from "@tx-agent-kit/query";
import { Effect } from "effect";

export const FeaturesListSpec = defineListQuery({
  name: "web.features",
  defaultLimit: 10,
  maxLimit: 50,
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "title", "status", "id"],
  filters: {
    status: Filter.enum(["open", "planned", "in_progress", "done"]),
    title: Filter.text(),
  },
});

export const CreditsLedgerListSpec = defineListQuery({
  name: "web.credits.ledger",
  defaultLimit: 10,
  maxLimit: 50,
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "amount", "kind", "id"],
  filters: {
    kind: Filter.enum(["grant", "reserve", "settle", "release", "refund"]),
    reference: Filter.text(),
  },
});

export const AuditJobsListSpec = defineListQuery({
  name: "web.audit.jobs",
  defaultLimit: 10,
  maxLimit: 50,
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "type", "id"],
  filters: {
    type: Filter.text(),
  },
});

export interface ClientListPage<Item> {
  readonly items: ReadonlyArray<Item>;
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly nextCursor: string | null;
  readonly prevCursor: string | null;
  readonly hasMore: boolean;
  readonly hasPrevious: boolean;
  readonly queryString: string;
}

export interface PageSliceOptions<Item, SortKey extends string> {
  readonly items: ReadonlyArray<Item>;
  readonly sortBy: SortKey;
  readonly sortOrder: SortDirection;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
  readonly cursor?: string | undefined;
  readonly encodeCursor: (payload: {
    readonly scopeHash: string;
    readonly direction: "forward" | "backward";
    readonly values: ReadonlyArray<CursorScalar>;
    readonly id: string;
  }) => string;
  readonly decodeCursor: (
    cursor: string,
    expectedScopeHash: string,
  ) => Effect.Effect<{ readonly id: string | number; readonly direction: "forward" | "backward" }, QueryError>;
  readonly getId: (item: Item) => string;
  readonly getSortValue: (item: Item, sortBy: SortKey) => string | number;
  readonly scopeKey: string;
  readonly searchParams: URLSearchParams;
}

function compareValues(a: string | number, b: string | number): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  const sa = String(a).toLowerCase();
  const sb = String(b).toLowerCase();
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/**
 * Deterministic client-side list slicer powered by `@tx-agent-kit/query`
 * cursor encoding/decoding and `toSearchParams` / `fromSearchParams`.
 */
export function buildClientListPage<Item, SortKey extends string>(
  options: PageSliceOptions<Item, SortKey>,
): ClientListPage<Item> {
  const limit = Math.max(1, options.limit ?? DEFAULT_LIMIT);
  const sorted = [...options.items].sort((left, right) => {
    const primary = compareValues(
      options.getSortValue(left, options.sortBy),
      options.getSortValue(right, options.sortBy),
    );
    const dir = options.sortOrder === "asc" ? 1 : -1;
    if (primary !== 0) return primary * dir;
    const leftId = options.getId(left);
    const rightId = options.getId(right);
    return (leftId < rightId ? -1 : leftId > rightId ? 1 : 0) * dir;
  });

  let startIndex = Math.max(0, options.offset ?? 0);

  if (options.cursor !== undefined && options.cursor.length > 0) {
    const decoded = Effect.runSync(
      Effect.option(options.decodeCursor(options.cursor, options.scopeKey)),
    );
    if (decoded._tag === "Some") {
      const idx = sorted.findIndex(
        (item) => options.getId(item) === String(decoded.value.id),
      );
      if (idx >= 0) {
        startIndex =
          decoded.value.direction === "forward"
            ? idx + 1
            : Math.max(0, idx - limit);
      }
    }
  }

  const pageItems = sorted.slice(startIndex, startIndex + limit);
  const hasPrevious = startIndex > 0;
  const hasMore = startIndex + limit < sorted.length;
  const last = pageItems.at(-1);
  const first = pageItems[0];

  const nextCursor =
    hasMore && last !== undefined
      ? options.encodeCursor({
          scopeHash: options.scopeKey,
          direction: "forward",
          values: [options.getSortValue(last, options.sortBy)],
          id: options.getId(last),
        })
      : null;

  const prevCursor =
    hasPrevious && first !== undefined
      ? options.encodeCursor({
          scopeHash: options.scopeKey,
          direction: "backward",
          values: [options.getSortValue(first, options.sortBy)],
          id: options.getId(first),
        })
      : null;

  return {
    items: pageItems,
    total: sorted.length,
    limit,
    offset: startIndex,
    nextCursor,
    prevCursor,
    hasMore,
    hasPrevious,
    queryString: options.searchParams.toString(),
  };
}
