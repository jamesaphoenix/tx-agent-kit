import type { Html } from "effect/ui/html"
import { cn } from "@/lib/utils"

interface ClassOption {
  readonly class?: string | undefined
}

/**
 * A bordered surface: `Card(h).children(CardHeader(h).children(...), CardContent(h).children(...))`.
 * `size: "sm"` tightens its spacing.
 */
export const Card = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly size?: "default" | "sm" | undefined } = {}
) =>
  h.div
    .class(cn("ring-foreground/10 bg-card text-card-foreground gap-(--card-spacing) overflow-hidden rounded-xl py-(--card-spacing) text-sm ring-1 [--card-spacing:--spacing(4)] has-data-[slot=card-footer]:pb-0 has-[>img:first-child]:pt-0 data-[size=sm]:[--card-spacing:--spacing(3)] data-[size=sm]:has-data-[slot=card-footer]:pb-0 *:[img:first-child]:rounded-t-xl *:[img:last-child]:rounded-b-xl group/card flex flex-col", options.class))
    .attrs({ "data-slot": "card", "data-size": options.size ?? "default" })

/** The title, description and action: `CardHeader(h).children(CardTitle(h).children("Title"), ...)`. */
export const CardHeader = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(
      cn(
        "gap-1 rounded-t-xl px-(--card-spacing) [.border-b]:pb-(--card-spacing) group/card-header @container/card-header grid auto-rows-min items-start has-data-[slot=card-action]:grid-cols-[1fr_auto] has-data-[slot=card-description]:grid-rows-[auto_auto]",
        options.class
      )
    )
    .attr("data-slot", "card-header")

/** The card's title: `CardTitle(h).children("Login to your account")`. */
export const CardTitle = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("text-base leading-snug font-medium group-data-[size=sm]/card:text-sm", options.class)).attr("data-slot", "card-title")

/** Muted text below the title: `CardDescription(h).children("...")`. */
export const CardDescription = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("text-muted-foreground text-sm", options.class)).attr("data-slot", "card-description")

/** A control in the header's top right corner: `CardAction(h).children(Button(h, ...))`. */
export const CardAction = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(cn("col-start-2 row-span-2 row-start-1 self-start justify-self-end", options.class))
    .attr("data-slot", "card-action")

/** The card's body: `CardContent(h).children(...)`. */
export const CardContent = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("px-(--card-spacing)", options.class)).attr("data-slot", "card-content")

/** A row at the bottom of the card: `CardFooter(h).children(Button(h).children("Save"))`. */
export const CardFooter = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("bg-muted/50 rounded-b-xl border-t p-(--card-spacing) flex items-center", options.class)).attr("data-slot", "card-footer")
