import { Input as InputPrimitive, type InputElement, type InputProps } from "effect/ui/kit"
import { cn } from "@/lib/utils"

export const inputClass =
  "dark:bg-input/30 border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 disabled:bg-input/50 dark:disabled:bg-input/80 h-8 rounded-lg border bg-transparent px-2.5 py-1 text-base transition-colors file:h-6 file:text-sm file:font-medium focus-visible:ring-3 aria-invalid:ring-3 md:text-sm w-full min-w-0 outline-none file:inline-flex file:border-0 file:bg-transparent file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50"

/**
 * A text input, styled as shadcn/ui's, whose value lives in your Model.
 *
 * `Input(h, { props: { value: model.email }, onUpdate: ({ value }) => Message.UpdatedEmail({ value }) }).attrs({ type: "email", id: "email" })`
 */
export const Input = <Msg, R = never>(
  h: { readonly input: InputElement<Msg> },
  options: {
    readonly class?: string | undefined
    readonly element?: InputElement<Msg, R> | undefined
    readonly props: InputProps
    readonly onUpdate?: ((event: { readonly value: string }) => NoInfer<Msg> | undefined) | undefined
  }
): InputElement<Msg, R> =>
  InputPrimitive(h, { element: options.element, props: options.props, onUpdate: options.onUpdate })
    .class(cn(inputClass, options.class))
    .attr("data-slot", "input")
