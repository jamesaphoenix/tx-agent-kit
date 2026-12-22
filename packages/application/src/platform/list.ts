import { failure, type DomainError } from "@tx-agent-kit/runtime";
import { Effect } from "effect";

interface ListParams<SortKey> {
  readonly cursor?: string | undefined;
  readonly offset?: number | undefined;
  readonly sortBy?: SortKey | undefined;
  readonly sortOrder?: "asc" | "desc" | undefined;
}

interface ListRequest extends ListParams<string> {
  readonly limit?: number | undefined;
}

interface ListQuery<SortKey> extends ListParams<SortKey> {
  readonly limit: number;
}

/** Map list parameters onto a domain list query, rejecting a sort field the query does not allow. */
export const toListQueryInput = <SortKey extends string>(
  input: ListRequest,
  def: { readonly sortable: ReadonlyArray<SortKey> },
  defaultLimit = 100,
): Effect.Effect<ListQuery<SortKey>, DomainError> => {
  const requested = input.sortBy;
  const sortBy =
    requested === undefined ? undefined : def.sortable.find((key) => key === requested);
  if (requested !== undefined && sortBy === undefined)
    return Effect.fail(failure("invalid", `Field "${requested}" is not sortable`));
  return Effect.succeed({
    limit: input.limit ?? defaultLimit,
    ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
    ...(input.offset !== undefined ? { offset: input.offset } : {}),
    ...(sortBy !== undefined ? { sortBy } : {}),
    ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
  });
};

/** Load one page of a domain list and return its items. */
export const listItems = <SortKey extends string, A, R>(
  input: ListRequest,
  def: { readonly sortable: ReadonlyArray<SortKey> },
  load: (
    query: ListQuery<SortKey>,
  ) => Effect.Effect<{ readonly items: readonly A[] }, DomainError, R>,
): Effect.Effect<A[], DomainError, R> =>
  toListQueryInput(input, def).pipe(
    Effect.flatMap(load),
    Effect.map((page) => [...page.items]),
  );
