import type { Html } from "effect/ui/html"
import { cn } from "@/lib/utils"

export const textareaClass =
  "border-input dark:bg-input/30 focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 disabled:bg-input/50 dark:disabled:bg-input/80 rounded-lg border bg-transparent px-2.5 py-2 text-base transition-colors focus-visible:ring-3 aria-invalid:ring-3 md:text-sm flex field-sizing-content min-h-16 w-full outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"

/** A `<textarea>` builder: what `Textarea` accepts as `element`, from the caller's `h.textarea`. */
export type TextareaElement<Msg, R = never> = Html.VoidElement<
  Msg,
  R,
  Html.EventsOf<"textarea">,
  HTMLTextAreaElement,
  "textarea"
>

/**
 * A multi-line text input, styled as shadcn/ui's, whose value lives in your Model.
 * It grows with its content (`field-sizing: content`).
 *
 * `Textarea(h, { props: { value: model.bio }, onUpdate: ({ value }) => Message.UpdatedBio({ value }) }).attr("placeholder", "Tell us about yourself")`
 */
export const Textarea = <Msg, R = never>(
  h: { readonly textarea: TextareaElement<Msg> },
  options: {
    readonly class?: string | undefined
    /** The caller's `h.textarea`, to stack a part on it, such as `field.control(h.textarea)`. */
    readonly element?: TextareaElement<Msg, R> | undefined
    readonly props: { readonly value: string; readonly disabled?: boolean | undefined }
    /** The message an edit sends, with the text the user left in the field. */
    readonly onUpdate?: ((event: { readonly value: string }) => NoInfer<Msg> | undefined) | undefined
  }
): TextareaElement<Msg, R> => {
  const disabled = options.props.disabled === true
  const { onUpdate } = options
  return (options.element ?? h.textarea)
    .class(cn(textareaClass, options.class))
    .attr("data-slot", "textarea")
    .forward((node) => {
      const textarea = node
        .value(options.props.value)
        .attr("data-disabled", disabled ? "" : undefined)
        .disabled(disabled)
      return !disabled && onUpdate !== undefined
        ? textarea.on("input", ({ value }) => onUpdate({ value }))
        : textarea
    })
}
