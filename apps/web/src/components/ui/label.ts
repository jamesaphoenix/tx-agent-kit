import type { Html } from "effect/ui/html"
import { cn } from "@/lib/utils"

/** A label: `Label(h).attr("for", "email").children("Email")`. */
export const Label = <Msg>(h: Html.H<Msg>, options: { readonly class?: string | undefined } = {}) =>
  h.label
    .class(
      cn(
        "gap-2 text-sm leading-none font-medium group-data-[disabled=true]:opacity-50 peer-disabled:opacity-50 flex items-center select-none group-data-[disabled=true]:pointer-events-none peer-disabled:cursor-not-allowed",
        options.class
      )
    )
    .attr("data-slot", "label")
