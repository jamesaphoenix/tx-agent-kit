import type { Html } from "effect/ui/html"
import { cn } from "@/lib/utils"

interface ClassOption {
  readonly class?: string | undefined
}

/** A keyboard key: `Kbd(h).children("⌘")`. */
export const Kbd = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.kbd
    .class(cn("bg-muted text-muted-foreground in-data-[slot=tooltip-content]:bg-background/20 in-data-[slot=tooltip-content]:text-background dark:in-data-[slot=tooltip-content]:bg-background/10 h-5 w-fit min-w-5 gap-1 rounded-sm px-1 font-sans text-xs font-medium [&_svg:not([class*='size-'])]:size-3 pointer-events-none inline-flex items-center justify-center select-none", options.class))
    .attr("data-slot", "kbd")

/** Keys pressed together: `KbdGroup(h).children(Kbd(h).children("Ctrl"), Kbd(h).children("B"))`. */
export const KbdGroup = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.kbd.class(cn("gap-1 inline-flex items-center", options.class)).attr("data-slot", "kbd-group")
