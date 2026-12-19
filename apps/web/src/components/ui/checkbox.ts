import type { Component, View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Checkbox as CheckboxPrimitive } from "effect/ui/kit"
import { Icon } from "@/lib/icon"
import { cn } from "@/lib/utils"
import { CheckIcon, MinusIcon } from "@/lib/icons"

type CheckboxParts = Component.Headless.Parts<typeof CheckboxPrimitive>

export const checkboxClass =
  "border-input dark:bg-input/30 data-checked:bg-primary data-checked:text-primary-foreground dark:data-checked:bg-primary data-checked:border-primary aria-invalid:aria-checked:border-primary aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 flex size-4 items-center justify-center rounded-[4px] border transition-colors group-has-disabled/field:opacity-50 focus-visible:ring-3 aria-invalid:ring-3 group-has-[:focus-visible]/field-label:ring-0 group-has-[:focus-visible]/field-label:not-data-checked:border-input group-has-[:focus-visible]/field-label:data-checked:border-primary peer relative shrink-0 outline-none after:absolute after:-inset-x-3 after:-inset-y-2 disabled:cursor-not-allowed disabled:opacity-50"

/** The box, from the kit's parts. Use it inside `CheckboxPrimitive`'s `view` for custom layouts. */
export const CheckboxRoot = <Msg>(
  h: Html.H<Msg>,
  checkbox: CheckboxParts,
  options: { readonly class?: string | undefined } = {}
) =>
  checkbox.root(h.button.class(cn(checkboxClass, options.class))).attr("data-slot", "checkbox")

/** The tick, or a dash while indeterminate. */
export const CheckboxIndicator = <Msg>(
  h: Html.H<Msg>,
  checkbox: CheckboxParts,
  options: { readonly class?: string | undefined } = {}
) =>
  checkbox
    .indicator(h.span.class(cn("[&>svg]:size-3.5 grid place-content-center text-current transition-none data-[unchecked]:hidden", options.class)))
    .attr("data-slot", "checkbox-indicator")
    .children(Icon(h, checkbox.indeterminate ? MinusIcon : CheckIcon))

/**
 * A checkbox, styled as shadcn/ui's. Name it with a `Label` pointing at
 * `props.id`, or `aria-label` through `attrs`.
 *
 * ```ts
 * Checkbox(h, {
 *   props: { checked: model.terms, id: "terms" },
 *   onEmit: { Toggled: ({ checked }) => Message.ToggledTerms({ checked }) }
 * })
 * ```
 */
export const Checkbox = <Msg>(
  h: Html.H<Msg>,
  options: View.Child.Options<
    typeof CheckboxPrimitive.props.Type,
    typeof CheckboxPrimitive.events.Type,
    NoInfer<Msg>
  > & {
    readonly class?: string | undefined
    readonly attrs?: Readonly<Record<string, string | undefined>> | undefined
  }
) =>
  CheckboxPrimitive(h, {
    ...options,
    view: (checkbox) =>
      CheckboxRoot(h, checkbox, { class: options.class })
        .attrs(options.attrs ?? {})
        .children(CheckboxIndicator(h, checkbox))
  })
