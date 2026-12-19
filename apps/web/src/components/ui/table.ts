import type { Html } from "effect/ui/html"
import { cn } from "@/lib/utils"

interface ClassOption {
  readonly class?: string | undefined
}

/**
 * A table in a container that scrolls sideways when it's too wide. The
 * builder is the `<table>`, so its children go inside it:
 * `Table(h).children(TableHeader(h).children(...), TableBody(h).children(...))`.
 */
export const Table = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.table
    .class(cn("w-full caption-bottom text-sm", options.class))
    .attr("data-slot", "table")
    .forward((table) =>
      h.div.class("relative w-full overflow-x-auto").attr("data-slot", "table-container").children(table)
    )

/** The `<thead>`: `TableHeader(h).children(TableRow(h).children(TableHead(h).children("Invoice")))`. */
export const TableHeader = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.thead.class(cn("[&_tr]:border-b", options.class)).attr("data-slot", "table-header")

/** The `<tbody>`. */
export const TableBody = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.tbody.class(cn("[&_tr:last-child]:border-0", options.class)).attr("data-slot", "table-body")

/** The `<tfoot>`, for totals. */
export const TableFooter = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.tfoot
    .class(cn("bg-muted/50 border-t font-medium [&>tr]:last:border-b-0", options.class))
    .attr("data-slot", "table-footer")

/** A row. Mark a selected one with `.attr("data-state", "selected")`. */
export const TableRow = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.tr
    .class(
      cn(
        "hover:bg-muted/50 data-[state=selected]:bg-muted border-b transition-colors has-aria-expanded:bg-muted/50",
        options.class
      )
    )
    .attr("data-slot", "table-row")

/** A header cell: `TableHead(h, { class: "text-right" }).children("Amount")`. */
export const TableHead = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.th
    .class(
      cn(
        "text-foreground h-10 px-2 text-left align-middle font-medium whitespace-nowrap [&:has([role=checkbox])]:pr-0",
        options.class
      )
    )
    .attr("data-slot", "table-head")

/** A data cell: `TableCell(h, { class: "font-medium" }).children("INV001")`. */
export const TableCell = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.td
    .class(
      cn(
        "p-2 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0",
        options.class
      )
    )
    .attr("data-slot", "table-cell")

/** A caption, drawn below the table: `TableCaption(h).children("A list of your recent invoices.")`. */
export const TableCaption = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.caption.class(cn("text-muted-foreground mt-4 text-sm", options.class)).attr("data-slot", "table-caption")
