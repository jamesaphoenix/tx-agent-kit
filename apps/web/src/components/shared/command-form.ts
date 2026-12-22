import { Cause, Exit, Schema } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Button, type ButtonVariants } from "@/components/ui/button";
import { FieldError, FieldGroup } from "@/components/ui/field";
import { Icon } from "@/lib/icon";
import { Loader2Icon } from "@/lib/icons";
import { cn } from "@/lib/utils";

export type SchemaValidationResult<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly message: string };

/**
 * Pure Effect Schema validator for form payloads without exceptions or `unknown`.
 */
export function validateFormInput<
  S extends Schema.Top & {
    readonly DecodingServices: never;
  },
>(schema: S, input: S["Encoded"]): SchemaValidationResult<S["Type"]> {
  const exit = Schema.decodeExit(schema)(input);
  if (Exit.isSuccess(exit)) {
    return { ok: true, value: exit.value };
  }
  const err = Cause.findErrorOption(exit.cause);
  return {
    ok: false,
    message:
      err._tag === "Some"
        ? err.value.message
        : "Please check the highlighted form fields.",
  };
}

export interface CommandFormOptions<Msg, R = never> {
  readonly submitting: boolean;
  readonly submitLabel: string;
  readonly submittingLabel?: string | undefined;
  readonly submitDisabled?: boolean | undefined;
  readonly submitVariant?: ButtonVariants["variant"] | undefined;
  readonly submitSize?: ButtonVariants["size"] | undefined;
  readonly submitClass?: string | undefined;
  readonly error?: string | undefined;
  readonly onSubmit: Msg;
  readonly class?: string | undefined;
  readonly footerExtra?: View.Content<Msg, R> | undefined;
}

export function CommandFormView<Msg, R = never>(
  h: Html.H<Msg>,
  options: CommandFormOptions<Msg, R>,
  ...fields: ReadonlyArray<View.Content<Msg, R> | undefined>
) {
  const disabled = options.submitting || options.submitDisabled === true;
  return h.form
    .class(cn("space-y-4", options.class))
    .attr("aria-busy", options.submitting ? "true" : "false")
    .on("submit", options.onSubmit)
    .children(
      FieldGroup(h).children(...fields),
      options.error !== undefined && options.error.length > 0
        ? FieldError(h, { errors: [options.error] })
        : undefined,
      h.div.class("flex flex-wrap items-center gap-2").children(
        Button(h, {
          variant: options.submitVariant ?? "default",
          size: options.submitSize ?? "default",
          class: options.submitClass,
          props: { disabled, type: "submit" },
        })
          .children(
            options.submitting
              ? Icon(h, Loader2Icon, { class: "size-4 animate-spin" })
              : undefined,
            options.submitting
              ? (options.submittingLabel ?? "Saving...")
              : options.submitLabel,
          ),
        options.footerExtra,
      ),
    );
}
