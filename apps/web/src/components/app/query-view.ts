import { Cause } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { formatErrorMessage, type KnownClientError } from "@/lib/errors";
import { Icon } from "@/lib/icon";
import { AlertCircleIcon, RefreshCcwIcon } from "@/lib/icons";
import type { ClientListPage } from "@/lib/list-query";

export interface QueryViewOptions<A, Msg, R = never> {
  readonly loading?: (() => View.Content<Msg, R>) | undefined;
  readonly isEmpty?: ((value: A) => boolean) | undefined;
  readonly emptyTitle?: string | undefined;
  readonly emptyDescription?: string | undefined;
  readonly emptyAction?: View.Content<Msg, R> | undefined;
  readonly errorTitle?: string | undefined;
  readonly onRetry?: Msg | undefined;
  readonly render: (value: A, waiting: boolean) => View.Content<Msg, R>;
}

function defaultSkeleton<Msg>(h: Html.H<Msg>) {
  return h.div
    .class("space-y-3 py-2")
    .attrs({ "aria-busy": "true", "data-query-loading": "true" })
    .children(
      Skeleton(h, { class: "h-6 w-48" }),
      Skeleton(h, { class: "h-20 w-full" }),
      Skeleton(h, { class: "h-20 w-full" }),
    );
}

function extractFailureMessage<E extends KnownClientError>(
  cause: Cause.Cause<E>,
): string {
  const err = Cause.findErrorOption(cause);
  if (err._tag === "Some") {
    return formatErrorMessage(err.value);
  }
  return Cause.pretty(cause);
}

export function isModuleDisabledFailure<A, E extends KnownClientError>(
  result: AsyncResult.AsyncResult<A, E> | undefined,
): boolean {
  if (result === undefined || !AsyncResult.isFailure(result)) return false;
  const message = extractFailureMessage(result.cause).toLowerCase();
  return (
    message.includes("module is not enabled") ||
    message.includes("modulenotenabled")
  );
}

/**
 * Unified AsyncResult presenter: loading skeleton, typed error alert with retry,
 * honest empty state, and settled data render.
 */
export function QueryView<A, E extends KnownClientError, Msg, R = never>(
  h: Html.H<Msg>,
  result: AsyncResult.AsyncResult<A, E>,
  options: QueryViewOptions<A, Msg, R>,
): View.Content<Msg, R> {
  if (AsyncResult.isInitial(result)) {
    return options.loading ? options.loading() : defaultSkeleton(h);
  }

  if (AsyncResult.isFailure(result)) {
    if (isModuleDisabledFailure(result)) {
      return Empty(h, { class: "border border-border" }).children(
        EmptyHeader(h).children(
          EmptyTitle(h).children("Optional module not enabled"),
          EmptyDescription(h).children(
            "Enable this module in your environment configuration (ENABLED_MODULES) to use it in this deployment.",
          ),
        ),
      );
    }
    return Alert(h, { variant: "destructive" }).children(
      Icon(h, AlertCircleIcon),
      AlertTitle(h).children(options.errorTitle ?? "Unable to load data"),
      AlertDescription(h).children(extractFailureMessage(result.cause)),
      options.onRetry !== undefined
        ? AlertAction(h).children(
            Button(h, {
              variant: "outline",
              size: "xs",
              onPress: options.onRetry,
            }).children(Icon(h, RefreshCcwIcon, { class: "size-3" }), "Retry"),
          )
        : undefined,
    );
  }

  if (options.isEmpty && options.isEmpty(result.value)) {
    return Empty(h, { class: "border border-border p-6 md:p-8" }).children(
      EmptyHeader(h).children(
        EmptyTitle(h).children(options.emptyTitle ?? "Nothing here yet"),
        options.emptyDescription !== undefined
          ? EmptyDescription(h).children(options.emptyDescription)
          : undefined,
      ),
      options.emptyAction !== undefined
        ? EmptyContent(h).children(options.emptyAction)
        : undefined,
    );
  }

  return options.render(result.value, result.waiting);
}

export interface SelectOptionItem {
  readonly value: string;
  readonly label: string;
}

export interface FilterSortToolbarOptions<Msg> {
  readonly searchValue: string;
  readonly searchLabel?: string | undefined;
  readonly searchPlaceholder?: string | undefined;
  readonly onSearch: (value: string) => Msg;
  readonly statusValue?: string | undefined;
  readonly statusLabel?: string | undefined;
  readonly statusOptions?: ReadonlyArray<SelectOptionItem> | undefined;
  readonly onStatus?: ((value: string) => Msg) | undefined;
  readonly sortBy?: string | undefined;
  readonly sortOptions?: ReadonlyArray<SelectOptionItem> | undefined;
  readonly onSortBy?: ((value: string) => Msg) | undefined;
  readonly sortOrder?: "asc" | "desc" | undefined;
  readonly onToggleSortOrder?: Msg | undefined;
}

export function FilterSortToolbar<Msg>(
  h: Html.H<Msg>,
  options: FilterSortToolbarOptions<Msg>,
) {
  return h.div
    .class("flex flex-wrap items-center gap-3")
    .attr("data-slot", "filter-sort-toolbar")
    .children(
      h.div.class("min-w-[200px] flex-1 max-w-sm").children(
        Input(h, {
          props: { value: options.searchValue },
          onUpdate: ({ value }) => options.onSearch(value),
        }).attrs({
          type: "search",
          "aria-label": options.searchLabel ?? "Filter items",
          placeholder: options.searchPlaceholder ?? "Search...",
        }),
      ),
      options.statusOptions !== undefined &&
        options.statusValue !== undefined &&
        options.onStatus !== undefined
        ? NativeSelect(h, {
            value: options.statusValue,
            onChange: ({ value }) => options.onStatus!(value),
          })
            .attr("aria-label", options.statusLabel ?? "Filter status")
            .children(
              options.statusOptions.map((item) =>
                NativeSelectOption(h)
                  .key(item.value)
                  .attr("value", item.value)
                  .children(item.label),
              ),
            )
        : undefined,
      options.sortOptions !== undefined &&
        options.sortBy !== undefined &&
        options.onSortBy !== undefined
        ? NativeSelect(h, {
            value: options.sortBy,
            onChange: ({ value }) => options.onSortBy!(value),
          })
            .attr("aria-label", "Sort field")
            .children(
              options.sortOptions.map((item) =>
                NativeSelectOption(h)
                  .key(item.value)
                  .attr("value", item.value)
                  .children(item.label),
              ),
            )
        : undefined,
      options.sortOrder !== undefined && options.onToggleSortOrder !== undefined
        ? Button(h, {
            variant: "outline",
            size: "sm",
            onPress: options.onToggleSortOrder,
          })
            .attr("aria-label", "Toggle sort order")
            .children(options.sortOrder === "asc" ? "Order: Ascending" : "Order: Descending")
        : undefined,
    );
}

export interface PaginationBarOptions<Item, Msg> {
  readonly page: ClientListPage<Item>;
  readonly onPrevious: Msg;
  readonly onNext: Msg;
}

export function PaginationBar<Item, Msg>(
  h: Html.H<Msg>,
  options: PaginationBarOptions<Item, Msg>,
) {
  const { page } = options;
  const from = page.total === 0 ? 0 : page.offset + 1;
  const to = Math.min(page.offset + page.items.length, page.total);

  return h.div
    .class(
      "flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-xs text-muted-foreground",
    )
    .attrs({
      "data-slot": "pagination-bar",
      "data-query-params": page.queryString,
    })
    .children(
      h.span.children(
        page.total === 0
          ? "Showing 0 results"
          : `Showing ${from}-${to} of ${page.total}`,
      ),
      h.div.class("flex items-center gap-2").children(
        Button(h, {
          variant: "outline",
          size: "sm",
          props: { disabled: !page.hasPrevious },
          onPress: options.onPrevious,
        }).children("Previous"),
        Button(h, {
          variant: "outline",
          size: "sm",
          props: { disabled: !page.hasMore },
          onPress: options.onNext,
        }).children("Next"),
      ),
    );
}
