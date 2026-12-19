import type { Component } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Field as FieldPrimitive, Fieldset as FieldsetPrimitive } from "effect/ui/kit"
import { cva, type VariantProps } from "class-variance-authority"
import { Label } from "@/components/ui/label"
import { cn } from "@/lib/utils"

/**
 * The kit's headless `Field`: generates the ids that tie a label, a control,
 * a description and an error together, and tracks focus and touched. Draw
 * the styled parts below in its `view`, passing it as `field`.
 */
export { FieldPrimitive }

/** The kit's headless `Fieldset`: names a `FieldSet` by its legend and disables every field inside. */
export { FieldsetPrimitive }

export type FieldParts = Component.Headless.Parts<typeof FieldPrimitive>
export type FieldsetParts = Component.Headless.Parts<typeof FieldsetPrimitive>

interface ClassOption {
  readonly class?: string | undefined
}

/**
 * A set of related fields: a `<fieldset>`. Pass `fieldset` to wire it to a
 * `FieldsetPrimitive` (named by its legend, disabled with it), or `field` to
 * make it the group of a single `FieldPrimitive`, such as a checkbox group.
 */
export const FieldSet = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly fieldset?: FieldsetParts | undefined
    readonly field?: FieldParts | undefined
  } = {}
) => {
  const element = h.fieldset
    .class(
      cn(
        "gap-4 has-[>[data-slot=checkbox-group]]:gap-3 has-[>[data-slot=radio-group]]:gap-3 flex flex-col",
        options.class
      )
    )
    .attr("data-slot", "field-set")
  return options.fieldset !== undefined
    ? options.fieldset.root(element)
    : options.field !== undefined
    ? options.field.group(element)
    : element
}

/**
 * The title of a `FieldSet`. `variant: "label"` draws it at label size.
 * Pass the same `fieldset` or `field` as its `FieldSet`.
 */
export const FieldLegend = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly variant?: "legend" | "label" | undefined
    readonly fieldset?: FieldsetParts | undefined
    readonly field?: FieldParts | undefined
  } = {}
) => {
  const element = h.legend
    .class(cn("mb-1.5 font-medium data-[variant=label]:text-sm data-[variant=legend]:text-base", options.class))
    .attrs({ "data-slot": "field-legend", "data-variant": options.variant ?? "legend" })
  return options.fieldset !== undefined
    ? options.fieldset.legend(element)
    : options.field !== undefined
    ? options.field.legend(element)
    : element
}

/** Stacks fields, with the spacing shadcn/ui uses between them. Container queries for `orientation: "responsive"` read it. */
export const FieldGroup = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(
      cn(
        "gap-5 data-[slot=checkbox-group]:gap-3 *:data-[slot=field-group]:gap-4 group/field-group @container/field-group flex w-full flex-col",
        options.class
      )
    )
    .attr("data-slot", "field-group")

export const fieldVariants = cva("data-[invalid=true]:text-destructive gap-2 group/field flex w-full", {
  variants: {
    orientation: {
      vertical: "flex-col *:w-full [&>.sr-only]:w-auto",
      horizontal:
        "flex-row items-center has-[>[data-slot=field-content]]:items-start *:data-[slot=field-label]:flex-auto has-[>[data-slot=field-content]]:[&>[role=checkbox],[role=radio]]:mt-px",
      responsive:
        "flex-col *:w-full @md/field-group:flex-row @md/field-group:items-center @md/field-group:*:w-auto @md/field-group:has-[>[data-slot=field-content]]:items-start @md/field-group:*:data-[slot=field-label]:flex-auto [&>.sr-only]:w-auto @md/field-group:has-[>[data-slot=field-content]]:[&>[role=checkbox],[role=radio]]:mt-px"
    }
  },
  defaultVariants: { orientation: "vertical" }
})

/**
 * One field: a label, a control, and their description and error.
 *
 * Markup alone: `Field(h).children(FieldLabel(h).attr("for", "email").children("Email"), Input(...).attr("id", "email"))`.
 *
 * With the kit, which writes the ids and reports `data-invalid`, `data-disabled`,
 * `data-touched` and the rest: draw it in a `FieldPrimitive`'s `view` and pass
 * `field` to every part.
 *
 * ```ts
 * FieldPrimitive(h, {
 *   props: { invalid: model.email === "", described: true },
 *   view: (field) =>
 *     Field(h, { field }).children(
 *       FieldLabel(h, { field }).children("Email"),
 *       Input(h, { element: field.control(h.input), props: { value: model.email }, onUpdate }),
 *       FieldDescription(h, { field }).children("We'll never share it."),
 *       FieldError(h, { field })?.children("Enter your email")
 *     )
 * })
 * ```
 */
export const Field = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & VariantProps<typeof fieldVariants> & { readonly field?: FieldParts | undefined } = {}
) => {
  const orientation = options.orientation ?? "vertical"
  const element = h.div
    .class(cn(fieldVariants({ orientation }), options.class))
    .attrs({ role: "group", "data-slot": "field", "data-orientation": orientation })
  return options.field !== undefined ? options.field.root(element) : element
}

/** Stacks a label and a description beside a control in a horizontal `Field`. */
export const FieldContent = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(cn("gap-0.5 group/field-content flex flex-1 flex-col leading-snug", options.class))
    .attr("data-slot", "field-content")

/**
 * The field's label. With `field`, it points at the field's control. Wrapping a
 * horizontal `Field` in it draws a selectable card.
 */
export const FieldLabel = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly field?: FieldParts | undefined } = {}
) => {
  const element = Label(h, {
    class: cn(
      "has-data-checked:bg-primary/5 has-data-checked:border-primary/30 dark:has-data-checked:border-primary/20 dark:has-data-checked:bg-primary/10 gap-2 leading-snug group-data-[disabled=true]/field:opacity-50 has-[>[data-slot=field]]:rounded-lg has-[>[data-slot=field]]:border has-[>[data-slot=field]]:not-has-[:disabled,[data-disabled]]:hover:bg-muted/50 has-[>[data-slot=field]]:has-[:focus-visible]:border-ring has-[>[data-slot=field]]:has-[:focus-visible]:ring-ring/50 has-[>[data-slot=field]]:has-[:focus-visible]:ring-3 *:data-[slot=field]:p-2.5 group/field-label peer/field-label flex w-fit",
      options.class
    )
  }).attr("data-slot", "field-label")
  return options.field !== undefined ? options.field.label(element) : element
}

/** A title that isn't a `<label>`, such as the heading of a choice card. */
export const FieldTitle = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(
      cn(
        "gap-2 leading-snug text-sm font-medium group-data-[disabled=true]/field:opacity-50 flex w-fit items-center",
        options.class
      )
    )
    .attr("data-slot", "field-label")

/**
 * Helper text. With `field`, the control points at it: pass `described: true`
 * to the `FieldPrimitive` too, which refuses a description drawn without it.
 */
export const FieldDescription = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly field?: FieldParts | undefined } = {}
) => {
  const element = h.p
    .class(
      cn(
        "text-muted-foreground text-left text-sm [[data-variant=legend]+&]:-mt-1.5 leading-normal font-normal group-has-data-horizontal/field:text-balance",
        options.class
      )
    )
    .attr("data-slot", "field-description")
  return options.field !== undefined ? options.field.description(element) : element
}

/**
 * A line between groups of fields, with optional text on it:
 * `FieldSeparator(h, { content: "Or continue with" })`.
 */
export const FieldSeparator = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly content?: string | undefined } = {}
) =>
  h.div
    .class(cn("-my-2 h-5 text-sm group-data-[variant=outline]/field-group:-mb-2 relative", options.class))
    .attrs({ "data-slot": "field-separator", "data-content": options.content !== undefined ? "true" : "false" })
    .children(
      h.div
        .class("bg-border absolute inset-0 top-1/2 h-px w-full shrink-0")
        .attrs({ role: "none", "data-slot": "separator", "data-orientation": "horizontal" }),
      options.content === undefined ? null : h.span
        .class("text-muted-foreground px-2 relative mx-auto block w-fit bg-background")
        .attr("data-slot", "field-separator-content")
        .children(options.content)
    )

/** The `<div>` builder `FieldError` returns. */
export type FieldErrorElement<Msg> = Html.Element<Msg, never, Html.EventsOf<"div">, HTMLDivElement, "div">

const fieldErrorClass = "text-destructive text-sm font-normal"

const errorList = <Msg>(h: Html.H<Msg>, errors: ReadonlyArray<string>) => {
  const unique = [...new Set(errors)]
  return unique.length === 1
    ? unique[0]
    : h.ul
      .class("ml-4 flex list-disc flex-col gap-1")
      .children(unique.map((error) => h.li.key(error).children(error)))
}

/**
 * The field's error message, with `role="alert"`.
 *
 * - With `field`, it renders only while the field is invalid and enabled:
 *   `FieldError(h, { field })?.children("Enter your email")`.
 * - With `errors`, it lists them (one as text, several as a list), and
 *   renders nothing for none: `FieldError(h, { field, errors: email.errors })`.
 */
export function FieldError<Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly field: FieldParts; readonly errors?: ReadonlyArray<string> | undefined }
): FieldErrorElement<Msg> | undefined
export function FieldError<Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly errors: ReadonlyArray<string> }
): FieldErrorElement<Msg> | undefined
export function FieldError<Msg>(h: Html.H<Msg>, options?: ClassOption): FieldErrorElement<Msg>
export function FieldError<Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly field?: FieldParts | undefined
    readonly errors?: ReadonlyArray<string> | undefined
  } = {}
) {
  if (options.errors !== undefined && options.errors.length === 0) return undefined
  const element = fieldErrorElement(h, options.class)
  const filled = options.errors === undefined ? element : element.children(errorList(h, options.errors))
  return options.field !== undefined ? options.field.error(filled) : filled
}

const fieldErrorElement = <Msg>(h: Html.H<Msg>, className: string | undefined) =>
  h.div.class(cn(fieldErrorClass, className)).attrs({ role: "alert", "data-slot": "field-error" })
