import type { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/shared/command-form";
import { SectionCard } from "@/components/shared/section-card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

export interface SpendCapFormOptions<Msg> {
  readonly value: string;
  readonly submitting: boolean;
  readonly error: string;
  readonly onSubmit: Msg;
  readonly onChange: (value: string) => Msg;
}

export function SpendCapForm<Msg>(
  h: Html.H<Msg>,
  options: SpendCapFormOptions<Msg>,
) {
  return SectionCard(
    h,
    {
      title: "Spending limit",
      description:
        "Set the maximum credits your organization can use each month.",
    },
    CommandFormView(
      h,
      {
        submitting: options.submitting,
        submitLabel: "Save spending cap",
        submittingLabel: "Saving...",
        error: options.error,
        onSubmit: options.onSubmit,
      },
      Field(h, { class: "max-w-md" }).children(
        FieldLabel(h)
          .attr("for", "monthly-credit-cap")
          .children("Monthly credit cap"),
        Input(h, {
          props: {
            value: options.value,
            disabled: options.submitting,
          },
          onUpdate: ({ value }) =>
            options.onChange(value),
        }).attrs({
          id: "monthly-credit-cap",
          type: "number",
          min: "1",
          step: "1",
          placeholder: "No cap",
        }),
        FieldDescription(h).children(
          "Leave blank for unlimited credit usage.",
        ),
      ),
    ),
  );
}
