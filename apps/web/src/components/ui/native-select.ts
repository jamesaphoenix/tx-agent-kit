import type { Html } from "effect/ui/html"
import { Icon } from "@/lib/icon"
import { cn } from "@/lib/utils"
import { ChevronDownIcon } from "@/lib/icons"

interface ClassOption {
  readonly class?: string | undefined
}

/**
 * The browser's own `<select>`, styled as shadcn/ui's. The value lives in your
 * Model: pass it as `value` and store what `onChange` reports. Chain the
 * options, and `id`, `name` or `aria-label`, on the result.
 *
 * ```ts
 * NativeSelect(h, { value: model.status, onChange: ({ value }) => Message.PickedStatus({ value }) })
 *   .attr("aria-label", "Status")
 *   .children(NativeSelectOption(h).attr("value", "todo").children("Todo"), ...)
 * ```
 */
export const NativeSelect = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly value: string
    readonly onChange?: ((event: { readonly value: string }) => Msg) | undefined
    readonly size?: "sm" | "default" | undefined
    readonly disabled?: boolean | undefined
  }
) => {
  const select = h.select
    .class(
      cn(
        "border-input placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground dark:bg-input/30 dark:hover:bg-input/50 focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 h-8 w-full min-w-0 appearance-none truncate rounded-lg border bg-transparent py-1 pr-8 pl-2.5 text-sm transition-colors select-none focus-visible:ring-3 aria-invalid:ring-3 data-[size=sm]:h-7 data-[size=sm]:rounded-[min(var(--radius-md),10px)] data-[size=sm]:py-0.5 outline-none disabled:pointer-events-none disabled:cursor-not-allowed",
        options.class
      )
    )
    .attrs({ "data-slot": "native-select", "data-size": options.size ?? "default" })
    .value(options.value)
    .disabled(options.disabled === true)
  const { onChange } = options
  const fullWidth = options.class?.split(/\s+/).includes("w-full") ?? false
  return (onChange === undefined ? select : select.on("change", ({ value }) => onChange({ value }))).forward((node) =>
    h.div
      .class(
        cn(
          "group/native-select relative max-w-full has-[select:disabled]:opacity-50",
          fullWidth ? "w-full" : "w-fit"
        )
      )
      .attr("data-slot", "native-select-wrapper")
      .children(
        node,
        Icon(h, ChevronDownIcon, {
          class: "text-muted-foreground top-1/2 right-2.5 size-4 -translate-y-1/2 pointer-events-none absolute select-none"
        })
      )
  )
}

/** An `<option>`: `NativeSelectOption(h).attr("value", "todo").children("Todo")`. */
export const NativeSelectOption = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.option.class(cn("bg-[Canvas] text-[CanvasText]", options.class)).attr("data-slot", "native-select-option")

/** An `<optgroup>`: `NativeSelectOptGroup(h).attr("label", "Fruits").children(...)`. */
export const NativeSelectOptGroup = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.optgroup.class(cn("bg-[Canvas] text-[CanvasText]", options.class)).attr("data-slot", "native-select-optgroup")
