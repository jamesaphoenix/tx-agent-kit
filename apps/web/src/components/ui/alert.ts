import type { Html } from "effect/ui/html"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

export const alertVariants = cva("grid gap-0.5 rounded-lg border px-2.5 py-2 text-left text-sm has-data-[slot=alert-action]:relative has-data-[slot=alert-action]:pr-18 has-[>svg]:grid-cols-[auto_1fr] has-[>svg]:gap-x-2 *:[svg]:row-span-2 *:[svg]:translate-y-0.5 *:[svg]:text-current *:[svg:not([class*='size-'])]:size-4 group/alert relative w-full", {
  variants: {
    variant: {
      default: "bg-card text-card-foreground",
      destructive: "text-destructive bg-card *:data-[slot=alert-description]:text-destructive/90 *:[svg]:text-current"
    }
  },
  defaultVariants: {
    variant: "default"
  }
})

export type AlertVariants = VariantProps<typeof alertVariants>

interface ClassOption {
  readonly class?: string | undefined
}

/**
 * A callout for the user's attention, with an optional icon first.
 *
 * `Alert(h, { variant: "destructive" }).children(Icon(h, AlertCircleIcon), AlertTitle(h).children("Error"), AlertDescription(h).children("..."))`
 */
export const Alert = <Msg>(h: Html.H<Msg>, options: AlertVariants & ClassOption = {}) =>
  h.div
    .class(cn(alertVariants({ variant: options.variant }), options.class))
    .attrs({ "data-slot": "alert", role: "alert" })

/** The alert's heading: `AlertTitle(h).children("Heads up!")`. */
export const AlertTitle = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(
      cn("font-medium group-has-[>svg]/alert:col-start-2 [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground", options.class)
    )
    .attr("data-slot", "alert-title")

/** The alert's body text: `AlertDescription(h).children("You can add components to your app.")`. */
export const AlertDescription = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(
      cn(
        "text-muted-foreground text-sm text-balance md:text-pretty [&_p:not(:last-child)]:mb-4 [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground",
        options.class
      )
    )
    .attr("data-slot", "alert-description")

/** A control in the alert's top right corner: `AlertAction(h).children(Button(h, { size: "xs" }).children("Undo"))`. */
export const AlertAction = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("absolute top-2 right-2", options.class)).attr("data-slot", "alert-action")
