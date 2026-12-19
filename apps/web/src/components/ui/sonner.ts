import type { Component } from "effect/ui"
import type { Html } from "effect/ui/html"
import { type ToastData, type ToastItem, ToastProvider } from "effect/ui/kit"
import { Icon } from "@/lib/icon"
import { cn } from "@/lib/utils"
import { CircleCheckIcon, InfoIcon, Loader2Icon, OctagonXIcon, TriangleAlertIcon, XIcon } from "@/lib/icons"

/**
 * The root: keeps the toasts, their timers and the stack. Render it once near
 * the root of the app, with the app's body and a `Toaster` in its `view`.
 * Any `update` below it posts with `$.send(ToastProvider, toast(...))`.
 */
export { ToastProvider }

export type ToasterParts = Component.Headless.Parts<typeof ToastProvider>

/** The content of a toast without its `type`, which the shorthands set. */
export type ToastContent = Omit<ToastData, "type">

const add = (data: ToastData) => ({ _tag: "RequestedAdd" as const, toast: data })

/**
 * Builds the request that shows a toast, for `$.send(ToastProvider, ...)`.
 * The sender picks the `id`, so it can update or close the toast later.
 *
 * ```ts
 * $.send(ToastProvider, toast({ id: `saved-${note.id}`, title: "Note saved" }))
 * $.send(ToastProvider, toast.success({ id: "event", title: "Event has been created" }))
 * ```
 *
 * `toast.loading` never times out: finish it with `updateToast` and the same `id`.
 */
export const toast = Object.assign(add, {
  success: (data: ToastContent) => add({ ...data, type: "success" }),
  info: (data: ToastContent) => add({ ...data, type: "info" }),
  warning: (data: ToastContent) => add({ ...data, type: "warning" }),
  error: (data: ToastContent) => add({ ...data, type: "error" }),
  loading: (data: ToastContent) => add({ ...data, type: "loading" })
})

/**
 * Changes the fields it names on a toast that shows:
 * `$.send(ToastProvider, updateToast({ id, type: "success", title: "Done" }))`.
 */
export const updateToast = (changes: ToastData) => ({ _tag: "RequestedUpdate" as const, ...changes })

/** Closes a toast: `$.send(ToastProvider, dismissToast(id))`. */
export const dismissToast = (id: string) => ({ _tag: "RequestedClose" as const, id })

const icons: Readonly<Record<string, <Msg>(h: Html.H<Msg>) => ReturnType<typeof Icon<Msg>>>> = {
  success: (h) => Icon(h, CircleCheckIcon),
  info: (h) => Icon(h, InfoIcon),
  warning: (h) => Icon(h, TriangleAlertIcon),
  error: (h) => Icon(h, OctagonXIcon),
  loading: (h) => Icon(h, Loader2Icon, { class: "animate-spin" })
}

/** An action button on a toast: its label, and the message a press sends. */
export interface ToastAction<Msg> {
  readonly label: string
  readonly onPress: Msg
}

export interface ToasterOptions<Msg> {
  /** Extra classes for the viewport, merged by `cn`. */
  readonly class?: string | undefined
  /** Draws a close button on each toast's corner. */
  readonly closeButton?: boolean | undefined
  /**
   * The action button of a toast, if it has one. Its message goes to the
   * component that draws the `Toaster`, and pressing it closes the toast.
   */
  readonly action?: ((toast: ToastItem) => ToastAction<Msg> | undefined) | undefined
}

const viewportClass =
  "group/toaster fixed inset-auto right-4 bottom-4 m-0 w-[356px] max-w-[calc(100vw-2rem)] overflow-visible border-0 bg-transparent p-0 text-popover-foreground outline-none sm:right-6 sm:bottom-6"

// The stack as sonner draws it: the front toast in full, the ones behind it
// peeking 14px above, shrunk by 5% each and cut to the front one's height,
// and every toast in a column while the pointer or focus is on the stack.
const toastClass = cn(
  "rounded-2xl bg-popover text-popover-foreground border-border absolute right-0 bottom-0 w-full rounded-lg border text-[13px] shadow-[0_4px_12px_rgba(0,0,0,0.1)] outline-none [overflow-wrap:anywhere] focus-visible:shadow-[0_4px_12px_rgba(0,0,0,0.1),0_0_0_2px_var(--ring)]",
  "[--gap:14px] [--height:var(--toast-frontmost-height,var(--toast-height))] [--offset-y:calc(-1*var(--toast-offset-y)-var(--toast-index)*var(--gap))]",
  "z-[calc(1000-var(--toast-index))] h-[var(--height)] data-[expanded]:h-[var(--toast-height)]",
  "[transform:translateY(calc(var(--toast-index)*-1*var(--gap)))_scale(calc(1-var(--toast-index)*0.05))] data-[expanded]:[transform:translateY(var(--offset-y))]",
  "data-[starting-style]:opacity-0 data-[starting-style]:[transform:translateY(100%)]!",
  "data-[ending-style]:opacity-0 data-[ending-style]:[transform:translateY(100%)]! data-[expanded]:data-[ending-style]:[transform:translateY(calc(var(--offset-y)+100%))]!",
  "data-[limited]:pointer-events-none data-[limited]:opacity-0",
  "[transition:transform_400ms,opacity_400ms,height_400ms,box-shadow_200ms]",
  "after:absolute after:top-full after:left-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-['']"
)

/**
 * Draws the toasts of a `ToastProvider` as shadcn/ui's Sonner: stacked at the
 * bottom right, with an icon for each `type` (`success`, `info`, `warning`,
 * `error`, `loading`), the title, the description and an optional action.
 *
 * ```ts
 * ToastProvider(h, {
 *   view: (toastProvider) => h.div(App(h, {}), Toaster(h, toastProvider))
 * })
 * ```
 */
export const Toaster = <Msg>(
  h: Html.H<Msg>,
  toastProvider: ToasterParts,
  options: ToasterOptions<NoInfer<Msg>> = {}
) =>
  toastProvider
    .viewport(h.div.class(cn(viewportClass, options.class)))
    .attr("data-slot", "sonner")
    .children(
      toastProvider.toasts.map((item) => {
        const icon = item.type === undefined ? undefined : icons[item.type]
        const action = options.action?.(item)
        return toastProvider.root({ element: h.div.class(toastClass), toast: item }).attr("data-slot", "toast").children(
          toastProvider
            .content({
              element: h.div.class(
                "flex h-full items-center gap-1.5 p-4 transition-opacity duration-400 data-[behind]:pointer-events-none data-[behind]:opacity-0 data-[expanded]:pointer-events-auto data-[expanded]:opacity-100"
              ),
              toast: item
            })
            .children(
              options.closeButton === true
                ? toastProvider
                  .close({
                    element: h.button.class(
                      "bg-popover text-popover-foreground border-border hover:bg-muted absolute top-0 left-0 z-10 flex size-5 -translate-x-[35%] -translate-y-[35%] cursor-pointer items-center justify-center rounded-full border p-0 transition-[opacity,background-color,border-color] outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    ),
                    toast: item
                  })
                  .attr("aria-label", "Close toast")
                  .children(Icon(h, XIcon, { class: "size-3" }))
                : undefined,
              icon === undefined
                ? undefined
                : h.span.class("-ml-[3px] mr-1 flex size-4 shrink-0 items-center").attr("data-icon", "").children(
                  icon(h)
                ),
              h.div.class("flex flex-col gap-0.5").children(
                item.title === undefined
                  ? undefined
                  : toastProvider.title({ element: h.div.class("leading-normal font-medium"), toast: item }).children(
                    item.title
                  ),
                item.description === undefined
                  ? undefined
                  : toastProvider
                    .description({ element: h.div.class("text-muted-foreground leading-[1.4]"), toast: item })
                    .children(item.description)
              ),
              action === undefined
                ? undefined
                : toastProvider
                  .action({
                    element: toastProvider.close({
                      element: h.button.class(
                        "bg-popover-foreground text-popover ml-auto flex h-6 shrink-0 cursor-pointer items-center rounded-[4px] px-2 text-xs font-medium transition-[opacity,box-shadow] outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                      ),
                      toast: item
                    }),
                    toast: item
                  })
                  .on("click", action.onPress)
                  .children(action.label)
            )
        )
      })
    )
