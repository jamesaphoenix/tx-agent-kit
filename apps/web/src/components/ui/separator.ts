import type { Html } from "effect/ui/html"
import { Separator as SeparatorPrimitive, type SeparatorProps } from "effect/ui/kit"
import { cn } from "@/lib/utils"

/**
 * A horizontal or vertical rule, decorative unless `decorative: false`.
 *
 * `Separator(h, { orientation: "vertical" })`
 */
export const Separator = <Msg>(
  h: Html.H<Msg>,
  options: SeparatorProps & {
    readonly class?: string | undefined
    /** A purely visual rule, hidden from assistive technology. `true` by default. */
    readonly decorative?: boolean | undefined
  } = {}
) =>
  SeparatorPrimitive(h, {
    element: options.decorative === false ? h.div : h.div.attr("role", "none"),
    props: { orientation: options.orientation }
  })
    .class(
      cn(
        "bg-border shrink-0 data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-px",
        options.class
      )
    )
    .attr("data-slot", "separator")
