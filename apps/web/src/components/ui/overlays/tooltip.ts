import type { Component } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Tooltip, TooltipProvider } from "effect/ui/kit"
import { cn } from "@/lib/utils"

/**
 * The root: owns the hover and focus timing and places the popup next to its
 * trigger, on top by default. Its `delay` prop (600 ms by default) is how long
 * the pointer rests before it opens. Draw the parts below in its `view`.
 */
export { Tooltip }

/**
 * Groups the tooltips below it: once one has been open, hovering another opens
 * it at once, and only one shows at a time.
 * `TooltipProvider(h, { props: {}, view: () => h.div(Tooltip(h, ...), Tooltip(h, ...)) })`.
 */
export { TooltipProvider }

export type TooltipParts = Component.Headless.Parts<typeof Tooltip>

interface ClassOption {
  readonly class?: string | undefined
}

/**
 * The button the tooltip describes. Give it an accessible name of its own. To
 * draw it as a `Button`, pass the part as its element:
 * `Button(h, { variant: "outline", element: TooltipTrigger(h, tooltip) })`.
 */
export const TooltipTrigger = <Msg>(h: Html.H<Msg>, tooltip: TooltipParts, options: ClassOption = {}) =>
  tooltip.trigger(h.button.class(options.class)).attr("data-slot", "tooltip-trigger")

/**
 * The popup with its arrow. It stays in the view while closed, hidden, so
 * draw it always: `TooltipContent(h, tooltip).children("Add to library")`.
 */
export const TooltipContent = <Msg>(h: Html.H<Msg>, tooltip: TooltipParts, options: ClassOption = {}) =>
  tooltip
    .popup(
      h.div.class(
        cn(
          "data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs has-data-[slot=kbd]:pr-1.5 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-[side=inline-start]:slide-in-from-right-2 data-[side=inline-end]:slide-in-from-left-2 z-50 w-fit max-w-xs origin-(--transform-origin) bg-foreground text-background",
          options.class
        )
      )
    )
    .attr("data-slot", "tooltip-content")
    .forward((popup) =>
      tooltip
        .positioner(
          h.div.class(
            "text-inherit z-50 overflow-visible border-0 bg-transparent p-0 transition-[display,overlay] transition-discrete duration-150 has-data-[instant]:duration-0"
          )
        )
        .children(
          popup.children(
            tooltip.arrow(
              h.div.class(
                "size-2.5 translate-y-[calc(-50%-2px)] rotate-45 rounded-[2px] data-[side=inline-end]:top-1/2! data-[side=inline-end]:-left-1 data-[side=inline-end]:-translate-y-1/2 data-[side=inline-start]:top-1/2! data-[side=inline-start]:-right-1 data-[side=inline-start]:-translate-y-1/2 z-50 bg-foreground fill-foreground data-[side=bottom]:top-1 data-[side=left]:top-1/2! data-[side=left]:-right-1 data-[side=left]:-translate-y-1/2 data-[side=right]:top-1/2! data-[side=right]:-left-1 data-[side=right]:-translate-y-1/2 data-[side=top]:-bottom-2.5"
              )
            )
          )
        )
    )
