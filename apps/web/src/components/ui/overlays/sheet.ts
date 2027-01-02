import type { Component } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Dialog } from "effect/ui/kit"
import { Icon } from "@/lib/icon"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { XIcon } from "@/lib/icons"

/**
 * The root, the kit's `Dialog`: owns open state, focus, dismissal and the top
 * layer. Draw the parts below in its `view`.
 */
export { Dialog as Sheet }

export type SheetParts = Component.Headless.Parts<typeof Dialog>

export type SheetSide = "top" | "right" | "bottom" | "left"

interface ClassOption {
  readonly class?: string | undefined
}

/**
 * The button that opens the sheet. To draw it as a `Button`, pass the part as
 * its element: `Button(h, { variant: "outline", element: SheetTrigger(h, sheet) })`.
 */
export const SheetTrigger = <Msg>(h: Html.H<Msg>, sheet: SheetParts, options: ClassOption = {}) =>
  sheet.trigger(h.button.class(options.class)).attr("data-slot", "sheet-trigger")

/** A button that closes the sheet. Style it with `Button(h, { element: SheetClose(h, sheet) })`. */
export const SheetClose = <Msg>(h: Html.H<Msg>, sheet: SheetParts, options: ClassOption = {}) =>
  sheet.close(h.button.class(options.class)).attr("data-slot", "sheet-close")

/** The layer that dims the page. `SheetContent` draws it for you. */
export const SheetOverlay = <Msg>(h: Html.H<Msg>, sheet: SheetParts, options: ClassOption = {}) =>
  sheet.backdrop(
    h.div.class(
      cn(
        "bg-black/10 supports-backdrop-filter:backdrop-blur-xs fixed inset-0 z-50 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0",
        options.class
      )
    )
  )?.attr("data-slot", "sheet-overlay")

/**
 * The panel, sliding in from `side` (`"right"` by default), with the overlay
 * and the close button. It renders nothing while the sheet is closed. Chain
 * its content on the result:
 * `SheetContent(h, sheet, { side: "left" }).children(SheetHeader(h).children(...), ...)`.
 */
export const SheetContent = <Msg>(
  h: Html.H<Msg>,
  sheet: SheetParts,
  options: ClassOption & {
    readonly side?: SheetSide | undefined
    readonly showCloseButton?: boolean | undefined
  } = {}
) => {
  const side = options.side ?? "right"
  return sheet
    .popup(
      h.div.class(
        cn(
          "bg-popover text-popover-foreground fixed z-50 flex flex-col gap-4 bg-clip-padding text-sm shadow-lg transition duration-200 ease-in-out data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:border-t data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:border-r data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:border-l data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-[side=left]:sm:max-w-sm data-[side=right]:sm:max-w-sm data-ending-style:opacity-0 data-starting-style:opacity-0 data-[side=bottom]:data-ending-style:translate-y-[2.5rem] data-[side=bottom]:data-starting-style:translate-y-[2.5rem] data-[side=left]:data-ending-style:translate-x-[-2.5rem] data-[side=left]:data-starting-style:translate-x-[-2.5rem] data-[side=right]:data-ending-style:translate-x-[2.5rem] data-[side=right]:data-starting-style:translate-x-[2.5rem] data-[side=top]:data-ending-style:translate-y-[-2.5rem] data-[side=top]:data-starting-style:translate-y-[-2.5rem]",
          options.class
        )
      )
    )
    .attrs({ "data-slot": "sheet-content", "data-side": side })
    .forward((popup) => {
      const portal = sheet.portal(h.div)
      if (portal === undefined) return h.el("template")
      return portal.attr("data-slot", "sheet-portal").children(
        SheetOverlay(h, sheet),
        options.showCloseButton === false
          ? popup
          : popup.children(
            Button(h, { variant: "ghost", size: "icon-sm", class: "absolute top-3 right-3", element: sheet.close(h.button) })
              .attr("data-slot", "sheet-close")
              .children(Icon(h, XIcon), h.span.class("sr-only").children("Close"))
          )
      )
    })
}

export const SheetHeader = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("gap-0.5 p-4 flex flex-col", options.class)).attr("data-slot", "sheet-header")

export const SheetFooter = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("gap-2 p-4 mt-auto flex flex-col", options.class)).attr("data-slot", "sheet-footer")

export const SheetTitle = <Msg>(h: Html.H<Msg>, sheet: SheetParts, options: ClassOption = {}) =>
  sheet.title(h.h2.class(cn("text-foreground text-base font-medium", options.class))).attr("data-slot", "sheet-title")

export const SheetDescription = <Msg>(h: Html.H<Msg>, sheet: SheetParts, options: ClassOption = {}) =>
  sheet
    .description(h.p.class(cn("text-muted-foreground text-sm", options.class)))
    .attr("data-slot", "sheet-description")
