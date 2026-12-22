import { ModuleDisabledError } from "@tx-agent-kit/runtime/errors";
import { Cause, Option, Schema, Struct } from "effect";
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

const isModuleDisabled = Schema.is(ModuleDisabledError);

export function isModuleDisabledFailure<A, E extends KnownClientError>(
  result: AsyncResult.AsyncResult<A, E> | undefined,
): boolean {
  return (
    result !== undefined &&
    AsyncResult.isFailure(result) &&
    Option.exists(Cause.findErrorOption(result.cause), isModuleDisabled)
  );
}

function EmptyView<A, Msg, R>(
  h: Html.H<Msg>,
  { emptyTitle, emptyDescription, emptyAction }: Partial<QueryViewOptions<A, Msg, R>>,
) {
  return Empty(h, { class: "border border-border p-6 md:p-8" }).children(
    EmptyHeader(h).children(
      EmptyTitle(h).children(emptyTitle ?? "Nothing here yet"),
      emptyDescription !== undefined
        ? EmptyDescription(h).children(emptyDescription)
        : undefined,
    ),
    emptyAction !== undefined ? EmptyContent(h).children(emptyAction) : undefined,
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

  if (options.isEmpty?.(result.value)) return EmptyView(h, options);

  return options.render(result.value, result.waiting);
}

interface Page<Item> {
  readonly items: ReadonlyArray<Item>;
  readonly nextCursor: string | null;
  readonly prevCursor: string | null;
}

export interface ListViewOptions<Item, Msg, R = never>
  extends Omit<QueryViewOptions<Page<Item>, Msg, R>, "isEmpty" | "render"> {
  /** Asks for the page behind a cursor. */
  readonly onPage: (cursor: string) => Msg;
  readonly render: (items: ReadonlyArray<Item>) => View.Content<Msg, R>;
}

/** QueryView for one page of a list, with Previous and Next when there are more pages. */
export function ListView<Item, E extends KnownClientError, Msg, R = never>(
  h: Html.H<Msg>,
  result: AsyncResult.AsyncResult<Page<Item>, E>,
  { onPage, render, ...options }: ListViewOptions<Item, Msg, R>,
): View.Content<Msg, R> {
  return QueryView(h, result, {
    ...options,
    render: ({ items, nextCursor, prevCursor }) =>
      h.div.class("space-y-4").children(
        items.length === 0 ? EmptyView(h, options) : render(items),
        PaginationBar(h, {
          onPrevious: prevCursor === null ? undefined : onPage(prevCursor),
          onNext: nextCursor === null ? undefined : onPage(nextCursor),
        }),
      ),
  });
}

/** How long a list waits for typing to stop before it asks the server. */
export const SEARCH_PAUSE = "250 millis";

/** The list filter for a search box, or none while the box is empty. */
export function searchFilter(text: string) {
  const contains = text.trim();
  return contains === "" ? undefined : { contains };
}

export interface ChoiceSelectOptions<Value extends string, Msg> {
  readonly label: string;
  /** The text of every value, in the order shown. */
  readonly labels: Readonly<Record<Value, string>>;
  readonly value: Value;
  readonly onPick: (value: Value) => Msg;
  readonly size?: "sm" | undefined;
}

/** A select over the keys of `labels`, so it only ever reports one of those values. */
export function ChoiceSelect<Value extends string, Msg>(
  h: Html.H<Msg>,
  { label, labels, value, onPick, size }: ChoiceSelectOptions<Value, Msg>,
) {
  const values = Struct.keys(labels);
  return NativeSelect(h, {
    size,
    value,
    onChange: (event) => onPick(values.find((item) => item === event.value) ?? value),
  })
    .attr("aria-label", label)
    .children(
      values.map((item) =>
        NativeSelectOption(h).key(item).attr("value", item).children(labels[item]),
      ),
    );
}

export interface FilterSortToolbarOptions<Filter extends string, SortKey extends string, Msg> {
  readonly search: {
    readonly label: string;
    readonly placeholder: string;
    readonly value: string;
    readonly onUpdate: (value: string) => Msg;
  };
  readonly filter: ChoiceSelectOptions<Filter, Msg>;
  readonly sort: Omit<ChoiceSelectOptions<SortKey, Msg>, "label">;
  readonly sortOrder: "asc" | "desc";
  readonly onToggleSortOrder: Msg;
}

export function FilterSortToolbar<Filter extends string, SortKey extends string, Msg>(
  h: Html.H<Msg>,
  { search, filter, sort, sortOrder, onToggleSortOrder }: FilterSortToolbarOptions<Filter, SortKey, Msg>,
) {
  return h.div
    .class("flex flex-wrap items-center gap-3")
    .attr("data-slot", "filter-sort-toolbar")
    .children(
      h.div.class("min-w-[200px] flex-1 max-w-sm").children(
        Input(h, {
          props: { value: search.value },
          onUpdate: ({ value }) => search.onUpdate(value),
        }).attrs({
          type: "search",
          "aria-label": search.label,
          placeholder: search.placeholder,
        }),
      ),
      ChoiceSelect(h, filter),
      ChoiceSelect(h, { ...sort, label: "Sort field" }),
      Button(h, { variant: "outline", size: "sm", onPress: onToggleSortOrder })
        .attr("aria-label", "Toggle sort order")
        .children(sortOrder === "asc" ? "Order: Ascending" : "Order: Descending"),
    );
}

export interface PaginationBarOptions<Msg> {
  /** Undefined when there is no page that way. */
  readonly onPrevious: Msg | undefined;
  readonly onNext: Msg | undefined;
}

export function PaginationBar<Msg>(
  h: Html.H<Msg>,
  { onPrevious, onNext }: PaginationBarOptions<Msg>,
) {
  if (onPrevious === undefined && onNext === undefined) return undefined;
  const button = (text: string, onPress: Msg | undefined) =>
    Button(h, {
      variant: "outline",
      size: "sm",
      props: { disabled: onPress === undefined },
      onPress,
    }).children(text);
  return h.div
    .class("flex items-center justify-end gap-2 border-t border-border pt-4")
    .attr("data-slot", "pagination-bar")
    .children(button("Previous", onPrevious), button("Next", onNext));
}
