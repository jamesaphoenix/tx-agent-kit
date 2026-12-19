import type { Html } from "effect/ui/html"
import { cn } from "@/lib/utils"

/** One icon's drawing: its box, whether it is stroked or filled, and its shapes. */
export interface IconData {
  readonly viewBox: string
  readonly stroke: boolean
  readonly nodes: ReadonlyArray<readonly [string, Readonly<Record<string, string>>]>
}

const paint = (data: IconData) => ({
  viewBox: data.viewBox,
  fill: data.stroke ? "none" : "currentColor",
  stroke: data.stroke ? "currentColor" : undefined,
  "stroke-width": data.stroke ? "2" : undefined,
  "stroke-linecap": data.stroke ? ("round" as const) : undefined,
  "stroke-linejoin": data.stroke ? ("round" as const) : undefined
})

/**
 * An icon from `@/lib/icons`, drawn with `h`. Decorative
 * (`aria-hidden`) and in the text colour. Its container sizes it, as
 * `[&_svg:not([class*='size-'])]:size-4` does, unless `class` sets a size.
 *
 * `Icon(h, ChevronDownIcon, { class: "opacity-50" })`
 */
export const Icon = <Msg>(
  h: Html.H<Msg>,
  icon: IconData,
  options: { readonly class?: string | undefined } = {}
) => {
  const svg = h.svg.class(cn(options.class)).attrs({
    xmlns: "http://www.w3.org/2000/svg",
    width: "24",
    height: "24",
    "aria-hidden": "true",
    "data-icon": ""
  })
  const shapes = (data: IconData) => data.nodes.map(([tag, attrs], index) => h.el(tag).key(String(index)).attrs(attrs))
  return svg.attrs(paint(icon)).children(shapes(icon))
}
