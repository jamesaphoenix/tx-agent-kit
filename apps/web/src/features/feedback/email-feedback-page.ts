import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/shared/command-form";
import { SimpleAppFrame } from "@/components/shared/public-shell";
import { QueryView } from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { formatErrorMessage } from "@/lib/errors";
import { AppRoute } from "@/lib/routes";
import {
  EmailFeedbackSessionQuery,
  SubmitEmailFeedbackCommand,
} from "./queries";

const EmailFeedbackMessage = UiSchema.TaggedEnum({
  SessionLoaded: {
    existingReason: Schema.NullOr(Schema.String),
    existingDetails: Schema.NullOr(Schema.String),
  },
  SelectedReason: { reason: Schema.String },
  UpdatedDetails: { value: Schema.String },
  SubmittedDetails: {},
  Succeeded: { reason: Schema.String },
  Failed: { message: Schema.String },
});

export const EmailFeedbackPage = Html.component({
  name: "EmailFeedbackPage",
  props: Schema.Struct({
    token: Schema.optional(Schema.String),
    initialReason: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({
    selectedReason: Schema.String,
    details: Schema.String,
    autoSubmitted: Schema.Boolean,
    recorded: Schema.Boolean,
    submitting: Schema.Boolean,
    error: Schema.String,
  }),
  message: EmailFeedbackMessage,
  queries: {
    session: {
      query: EmailFeedbackSessionQuery,
      args: ({ props }) =>
        props.token && props.token.trim().length > 0
          ? { token: props.token.trim() }
          : undefined,
      onChange: (result) =>
        result._tag === "Success" && !result.waiting
          ? EmailFeedbackMessage.SessionLoaded({
              existingReason: result.value.existingReason,
              existingDetails: result.value.existingDetails,
            })
          : undefined,
    },
  },
}).make({
  init: ($) => ({
    selectedReason: $.props.initialReason?.trim() ?? "",
    details: "",
    autoSubmitted: false,
    recorded: false,
    submitting: false,
    error: "",
  }),
  head: () => [Head.title("Share quick feedback")],
  update: ($, message) =>
    EmailFeedbackMessage.match(message, {
      SessionLoaded: ({ existingReason, existingDetails }) => {
        const token = $.props.token?.trim() ?? "";
        const initialReason = $.props.initialReason?.trim() ?? "";
        const hydratedDetails =
          $.model.details.length > 0 ? $.model.details : (existingDetails ?? "");
        if (!$.model.autoSubmitted && initialReason.length > 0 && token.length > 0) {
          return $.evolve({
            autoSubmitted: true,
            selectedReason: initialReason,
            details: hydratedDetails,
            submitting: true,
            error: "",
          }).run(
            SubmitEmailFeedbackCommand.make({
              payload: {
                token,
                reason: initialReason,
              },
            }).pipe(
              Command.match({
                onSuccess: (res) =>
                  EmailFeedbackMessage.Succeeded({ reason: res.reason }),
                onFailure: (err) =>
                  EmailFeedbackMessage.Failed({
                    message: formatErrorMessage(err),
                  }),
              }),
            ),
          );
        }
        return $.evolve({
          autoSubmitted: true,
          selectedReason:
            $.model.selectedReason || existingReason || "",
          details: hydratedDetails,
        });
      },
      SelectedReason: ({ reason }) => {
        const token = $.props.token?.trim() ?? "";
        if (!token) {
          return $.evolve({ error: "Missing feedback token." });
        }
        const trimmedDetails = $.model.details.trim();
        return $.evolve({
          selectedReason: reason,
          submitting: true,
          error: "",
        }).run(
          SubmitEmailFeedbackCommand.make({
            payload: {
              token,
              reason,
              ...(trimmedDetails.length > 0
                ? { details: trimmedDetails }
                : {}),
            },
          }).pipe(
            Command.match({
              onSuccess: (res) =>
                EmailFeedbackMessage.Succeeded({ reason: res.reason }),
              onFailure: (err) =>
                EmailFeedbackMessage.Failed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        );
      },
      UpdatedDetails: ({ value }) => $.evolve({ details: value, error: "" }),
      SubmittedDetails: () => {
        const token = $.props.token?.trim() ?? "";
        const reason = $.model.selectedReason.trim();
        if (!token) {
          return $.evolve({ error: "Missing feedback token." });
        }
        if (!reason) {
          return $.evolve({ error: "Choose a reason above before saving." });
        }
        const trimmedDetails = $.model.details.trim();
        return $.evolve({ submitting: true, error: "" }).run(
          SubmitEmailFeedbackCommand.make({
            payload: {
              token,
              reason,
              details: trimmedDetails.length > 0 ? trimmedDetails : null,
            },
          }).pipe(
            Command.match({
              onSuccess: (res) =>
                EmailFeedbackMessage.Succeeded({ reason: res.reason }),
              onFailure: (err) =>
                EmailFeedbackMessage.Failed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        );
      },
      Succeeded: ({ reason }) =>
        $.evolve({
          selectedReason: reason,
          recorded: true,
          submitting: false,
          error: "",
        }),
      Failed: ({ message: error }) => $.evolve({ submitting: false, error }),
    }),
  view: (h, model) => {
    const token = h.props.token?.trim() ?? "";
    return SimpleAppFrame(
      h,
      { backHref: AppRoute.Home.href(), backLabel: "Back home" },
      h.div.class("mx-auto max-w-xl space-y-6").children(
        PageHeader(h, {
          eyebrow: "Quick feedback",
          title: "Share your feedback",
          description:
            "One click tells us what mattered most. Optional notes are welcome too.",
        }),
        token.length === 0
          ? Alert(h, { variant: "destructive" }).children(
              AlertTitle(h).children("Invalid feedback link"),
              AlertDescription(h).children(
                "This link is missing its verification token. Please use the link from your email.",
              ),
            )
          : h.queries.session !== undefined
            ? QueryView(h, h.queries.session, {
                render: (session) =>
                  SectionCard(
                    h,
                    {
                      title: "What best describes your experience?",
                      description:
                        "Click any option below to record or update your answer.",
                    },
                    h.div.class("space-y-5").children(
                      model.recorded
                        ? Alert(h).children(
                            AlertTitle(h).children("Thanks for your feedback"),
                            AlertDescription(h).children(
                              "Your response has been saved. You can add optional details below.",
                            ),
                          )
                        : undefined,
                      h.div.class("grid gap-2 sm:grid-cols-2").children(
                        session.reasons.map((opt) => {
                          const active = model.selectedReason === opt.reason;
                          return Button(h, {
                            variant: active ? "default" : "outline",
                            size: "sm",
                            class: "justify-start text-left",
                            props: { disabled: model.submitting },
                            onPress: EmailFeedbackMessage.SelectedReason({
                              reason: opt.reason,
                            }),
                          })
                            .key(opt.reason)
                            .children(opt.label);
                        }),
                      ),
                      CommandFormView(
                        h,
                        {
                          submitting: model.submitting,
                          submitLabel: "Save details",
                          submittingLabel: "Saving...",
                          error: model.error,
                          onSubmit: EmailFeedbackMessage.SubmittedDetails(),
                        },
                        Field(h).children(
                          FieldLabel(h)
                            .attr("for", "email-feedback-details")
                            .children("Anything else we should know? (optional)"),
                          Textarea(h, {
                            props: {
                              value: model.details,
                              disabled: model.submitting,
                            },
                            onUpdate: ({ value }) =>
                              EmailFeedbackMessage.UpdatedDetails({ value }),
                          }).attrs({
                            id: "email-feedback-details",
                            "aria-label": "Additional feedback details",
                            placeholder:
                              "Share any details that would help us improve...",
                          }),
                        ),
                      ),
                    ),
                  ),
              })
            : undefined,
      ),
    );
  },
});
