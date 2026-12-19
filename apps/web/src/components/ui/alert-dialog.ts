import type { Html } from "effect/ui/html"
import { AlertDialog, type AlertDialogParts } from "effect/ui/kit"
import { Button, type ButtonOptions } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/**
 * The root: a modal `Dialog` with `role="alertdialog"` that a press outside
 * doesn't close. Draw the parts below in its `view`.
 */
export { AlertDialog }

export type { AlertDialogParts }

interface ClassOption {
  readonly class?: string | undefined
}

/**
 * The button that opens the alert dialog. To draw it as a `Button`, pass the
 * part as its element: `Button(h, { variant: "outline", element: AlertDialogTrigger(h, alertDialog) })`.
 */
export const AlertDialogTrigger = <Msg>(h: Html.H<Msg>, alertDialog: AlertDialogParts, options: ClassOption = {}) =>
  alertDialog.trigger(h.button.class(options.class)).attr("data-slot", "alert-dialog-trigger")

/** The layer that dims the page. `AlertDialogContent` draws it for you. */
export const AlertDialogOverlay = <Msg>(h: Html.H<Msg>, alertDialog: AlertDialogParts, options: ClassOption = {}) =>
  alertDialog.backdrop(
    h.div.class(
      cn(
        "data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs fixed inset-0 isolate z-50",
        options.class
      )
    )
  )?.attr("data-slot", "alert-dialog-overlay")

/**
 * The alert dialog's box, with the overlay. It renders nothing while the
 * alert dialog is closed. `size: "sm"` draws a narrow box with the footer's
 * buttons side by side.
 *
 * `AlertDialogContent(h, alertDialog).children(AlertDialogHeader(h).children(...), AlertDialogFooter(h).children(...))`
 */
export const AlertDialogContent = <Msg>(
  h: Html.H<Msg>,
  alertDialog: AlertDialogParts,
  options: ClassOption & { readonly size?: "default" | "sm" | undefined } = {}
) =>
  alertDialog
    .popup(
      h.div.class(
        cn(
          "data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 data-closed:zoom-out-95 data-open:zoom-in-95 bg-popover text-popover-foreground ring-foreground/10 gap-4 rounded-xl p-4 ring-1 duration-100 data-[size=default]:max-w-xs data-[size=sm]:max-w-xs data-[size=default]:sm:max-w-sm group/alert-dialog-content fixed top-1/2 left-1/2 z-50 grid w-full -translate-x-1/2 -translate-y-1/2 outline-none",
          options.class
        )
      )
    )
    .attrs({ "data-slot": "alert-dialog-content", "data-size": options.size ?? "default" })
    .forward((popup) => {
      const portal = alertDialog.portal(h.div)
      if (portal === undefined) return h.el("template")
      return portal.attr("data-slot", "alert-dialog-portal").children(AlertDialogOverlay(h, alertDialog), popup)
    })

export const AlertDialogHeader = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(
      cn(
        "grid grid-rows-[auto_1fr] place-items-center gap-1.5 text-center has-data-[slot=alert-dialog-media]:grid-rows-[auto_auto_1fr] has-data-[slot=alert-dialog-media]:gap-x-4 sm:group-data-[size=default]/alert-dialog-content:place-items-start sm:group-data-[size=default]/alert-dialog-content:text-left sm:group-data-[size=default]/alert-dialog-content:has-data-[slot=alert-dialog-media]:grid-rows-[auto_1fr]",
        options.class
      )
    )
    .attr("data-slot", "alert-dialog-header")

export const AlertDialogFooter = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(
      cn(
        "bg-muted/50 -mx-4 -mb-4 rounded-b-xl border-t p-4 flex flex-col-reverse gap-2 group-data-[size=sm]/alert-dialog-content:grid group-data-[size=sm]/alert-dialog-content:grid-cols-2 sm:flex-row sm:justify-end",
        options.class
      )
    )
    .attr("data-slot", "alert-dialog-footer")

export const AlertDialogTitle = <Msg>(h: Html.H<Msg>, alertDialog: AlertDialogParts, options: ClassOption = {}) =>
  alertDialog
    .title(
      h.h2.class(
        cn(
          "text-base font-medium sm:group-data-[size=default]/alert-dialog-content:group-has-data-[slot=alert-dialog-media]/alert-dialog-content:col-start-2",
          options.class
        )
      )
    )
    .attr("data-slot", "alert-dialog-title")

export const AlertDialogDescription = <Msg>(h: Html.H<Msg>, alertDialog: AlertDialogParts, options: ClassOption = {}) =>
  alertDialog
    .description(h.p.class(cn("text-muted-foreground *:[a]:hover:text-foreground text-sm text-balance md:text-pretty *:[a]:underline *:[a]:underline-offset-3", options.class)))
    .attr("data-slot", "alert-dialog-description")

/** An icon or an image above the title: `AlertDialogMedia(h).children(Icon(h, Trash2))`. */
export const AlertDialogMedia = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(
      cn(
        "bg-muted mb-2 inline-flex size-10 items-center justify-center rounded-md sm:group-data-[size=default]/alert-dialog-content:row-span-2 *:[svg:not([class*='size-'])]:size-6",
        options.class
      )
    )
    .attr("data-slot", "alert-dialog-media")

/**
 * The answer that acts, a `Button` that sends your message. Close the alert
 * dialog in `update`: `AlertDialogAction(h, { onPress: Message.ClickedContinue() }).children("Continue")`.
 */
export const AlertDialogAction = <Msg>(h: Html.H<Msg>, options: Omit<ButtonOptions<Msg, never>, "element"> = {}) =>
  Button(h, { ...options, class: cn("", options.class) }).attr("data-slot", "alert-dialog-action")

/**
 * The answer that closes the alert dialog, an outline `Button` that takes
 * focus when it opens: `AlertDialogCancel(h, alertDialog).children("Cancel")`.
 */
export const AlertDialogCancel = <Msg>(
  h: Html.H<Msg>,
  alertDialog: AlertDialogParts,
  options: Omit<ButtonOptions<Msg, never>, "element" | "onPress"> = {}
) =>
  Button(h, {
    ...options,
    variant: options.variant ?? "outline",
    class: cn("", options.class),
    element: alertDialog.initialFocus(alertDialog.close(h.button))
  }).attr("data-slot", "alert-dialog-cancel")
