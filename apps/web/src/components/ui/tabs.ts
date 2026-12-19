import type { Component } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Tabs } from "effect/ui/kit"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

/**
 * The root: owns the roving focus, the ids and the panel transitions. The
 * active tab lives in your Model. Draw `TabsRoot` in its `view`.
 */
export { Tabs }

export type TabsParts = Component.Headless.Parts<typeof Tabs>

interface ClassOption {
  readonly class?: string | undefined
}

/** The element around the list and the panels: `TabsRoot(h, tabs).children(TabsList(...), ...)`. */
export const TabsRoot = <Msg>(h: Html.H<Msg>, tabs: TabsParts, options: ClassOption = {}) =>
  tabs
    .root(h.div.class(cn("gap-2 group/tabs flex data-horizontal:flex-col", options.class)))
    .attr("data-slot", "tabs")

export const tabsListVariants = cva(
  "rounded-lg p-[3px] group-data-horizontal/tabs:h-8 data-[variant=line]:rounded-none group/tabs-list inline-flex w-fit items-center justify-center text-muted-foreground group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col",
  {
    variants: {
      variant: {
        default: "bg-muted",
        line: "gap-1 bg-transparent"
      }
    },
    defaultVariants: {
      variant: "default"
    }
  }
)

/** The row of tabs: a muted pill, or a bare row with `variant: "line"`. */
export const TabsList = <Msg>(
  h: Html.H<Msg>,
  tabs: TabsParts,
  options: ClassOption & VariantProps<typeof tabsListVariants> = {}
) =>
  tabs
    .list(h.div.class(cn(tabsListVariants({ variant: options.variant }), options.class)))
    .attrs({ "data-slot": "tabs-list", "data-variant": options.variant ?? "default" })

/** One tab, for an entry of the `tabs` prop: `TabsTrigger(h, tabs, { value: "account" }).children("Account")`. */
export const TabsTrigger = <Msg>(
  h: Html.H<Msg>,
  tabs: TabsParts,
  options: ClassOption & { readonly value: string }
) =>
  tabs
    .tab({
      element: h.button.class(
        cn(
          "gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-sm font-medium group-data-[variant=default]/tabs-list:data-active:shadow-sm group-data-[variant=line]/tabs-list:data-active:shadow-none [&_svg:not([class*='size-'])]:size-4 has-data-[icon=inline-end]:pr-1 has-data-[icon=inline-start]:pl-1 relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center whitespace-nowrap text-foreground/60 transition-all group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 dark:text-muted-foreground dark:hover:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0",
          options.class
        )
      ),
      value: options.value
    })
    .attr("data-slot", "tabs-trigger")

/**
 * The panel of a tab. It returns `undefined` while hidden:
 * `TabsContent(h, tabs, { value: "account" })?.children(...)`.
 */
export const TabsContent = <Msg>(
  h: Html.H<Msg>,
  tabs: TabsParts,
  options: ClassOption & { readonly value: string }
) =>
  tabs
    .panel({ element: h.div.class(cn("text-sm flex-1 outline-none", options.class)), value: options.value })
    ?.attr("data-slot", "tabs-content")
