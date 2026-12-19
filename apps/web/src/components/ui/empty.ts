import type { Html } from "effect/ui/html"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

interface ClassOption {
  readonly class?: string | undefined
}

/** An empty state: `Empty(h).children(EmptyHeader(h).children(...), EmptyContent(h).children(...))`. */
export const Empty = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(
      cn(
        "gap-4 rounded-xl border-dashed p-6 flex w-full min-w-0 flex-1 flex-col items-center justify-center text-center text-balance",
        options.class
      )
    )
    .attr("data-slot", "empty")

/** The media, title and description: `EmptyHeader(h).children(EmptyMedia(h), EmptyTitle(h), ...)`. */
export const EmptyHeader = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("gap-2 flex max-w-sm flex-col items-center", options.class)).attr("data-slot", "empty-header")

export const emptyMediaVariants = cva(
  "mb-2 flex shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        icon: "bg-muted text-foreground flex size-8 shrink-0 items-center justify-center rounded-lg [&_svg:not([class*='size-'])]:size-4"
      }
    },
    defaultVariants: {
      variant: "default"
    }
  }
)

/** An icon or avatar above the title: `EmptyMedia(h, { variant: "icon" }).children(Icon(h, FolderCodeIcon))`. */
export const EmptyMedia = <Msg>(h: Html.H<Msg>, options: VariantProps<typeof emptyMediaVariants> & ClassOption = {}) =>
  h.div
    .class(cn(emptyMediaVariants({ variant: options.variant }), options.class))
    .attrs({ "data-slot": "empty-icon", "data-variant": options.variant ?? "default" })

/** The empty state's heading: `EmptyTitle(h).children("No Projects Yet")`. */
export const EmptyTitle = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("text-sm font-medium tracking-tight", options.class)).attr("data-slot", "empty-title")

/** What's missing and what to do: `EmptyDescription(h).children("...")`. */
export const EmptyDescription = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(
      cn(
        "text-sm/relaxed text-muted-foreground [&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-primary",
        options.class
      )
    )
    .attr("data-slot", "empty-description")

/** Actions below the header: `EmptyContent(h).children(Button(h).children("Create Project"))`. */
export const EmptyContent = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(cn("gap-2.5 text-sm flex w-full max-w-sm min-w-0 flex-col items-center text-balance", options.class))
    .attr("data-slot", "empty-content")
