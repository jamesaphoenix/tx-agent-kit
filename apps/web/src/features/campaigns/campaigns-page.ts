import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AdminGate } from "@/components/shared/admin-gate";
import { CommandFormView } from "@/components/shared/command-form";
import { ConfirmAction } from "@/components/shared/confirm-action";
import { isModuleDisabledFailure, ListView } from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { Textarea } from "@/components/ui/textarea";
import { formatErrorMessage } from "@/lib/errors";
import {
  CampaignsQuery,
  CancelCampaignCommand,
  CreateCampaignCommand,
  EnrollCampaignCommand,
} from "./queries";

const CampaignsMessage = UiSchema.TaggedEnum({
  ChangedPage: { cursor: Schema.String },
  UpdatedName: { value: Schema.String },
  UpdatedTrigger: { value: Schema.String },
  UpdatedSubject: { value: Schema.String },
  UpdatedBody: { value: Schema.String },
  UpdatedEnrollEmail: { campaignId: Schema.String, value: Schema.String },
  SubmittedCreate: {},
  SubmittedEnroll: { campaignId: Schema.String },
  ConfirmedCancel: { campaignId: Schema.String },
  Succeeded: {
    text: Schema.String,
    resetForm: Schema.Boolean,
    enrolledCampaignId: Schema.optional(Schema.String),
  },
  FormFailed: { message: Schema.String },
  Failed: { message: Schema.String },
});

export const CampaignsPage = Html.component({
  name: "CampaignsPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    admin: Schema.Boolean,
  }),
  model: Schema.Struct({
    cursor: Schema.optional(Schema.String),
    name: Schema.String,
    trigger: Schema.String,
    subject: Schema.String,
    body: Schema.String,
    enrollEmailByCampaign: Schema.Record(Schema.String, Schema.String),
    submitting: Schema.Boolean,
    formError: Schema.String,
  }),
  message: CampaignsMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    campaigns: {
      query: CampaignsQuery,
      args: ({ props, model }) =>
        props.admin
          ? { params: { tenantId: props.tenantId }, query: { cursor: model.cursor } }
          : undefined,
    },
  },
}).make({
  init: () => ({
    name: "",
    trigger: "",
    subject: "",
    body: "",
    enrollEmailByCampaign: {},
    submitting: false,
    formError: "",
  }),
  head: () => [Head.title("Email campaigns")],
  update: ($, message) =>
    CampaignsMessage.match(message, {
      ChangedPage: ({ cursor }) => $.evolve({ cursor }),
      UpdatedName: ({ value }) => $.evolve({ name: value, formError: "" }),
      UpdatedTrigger: ({ value }) => $.evolve({ trigger: value, formError: "" }),
      UpdatedSubject: ({ value }) => $.evolve({ subject: value, formError: "" }),
      UpdatedBody: ({ value }) => $.evolve({ body: value, formError: "" }),
      UpdatedEnrollEmail: ({ campaignId, value }) =>
        $.evolve({
          enrollEmailByCampaign: {
            ...$.model.enrollEmailByCampaign,
            [campaignId]: value,
          },
        }),
      SubmittedCreate: () => {
        if (
          !$.model.name.trim() ||
          !$.model.trigger.trim() ||
          !$.model.subject.trim() ||
          !$.model.body.trim()
        ) {
          return $.evolve({ formError: "All campaign fields are required." });
        }
        return $.evolve({ submitting: true, formError: "" }).run(
          CreateCampaignCommand.make({
            params: { tenantId: $.props.tenantId },
            payload: {
              name: $.model.name.trim(),
              trigger: $.model.trigger.trim(),
              steps: [
                {
                  delayMs: 0,
                  subject: $.model.subject.trim(),
                  body: $.model.body.trim(),
                },
              ],
            },
          }).pipe(
            Command.match({
              onSuccess: () =>
                CampaignsMessage.Succeeded({
                  text: "Campaign created.",
                  resetForm: true,
                }),
              onFailure: (err) =>
                CampaignsMessage.FormFailed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        );
      },
      SubmittedEnroll: ({ campaignId }) => {
        const email = ($.model.enrollEmailByCampaign[campaignId] ?? "").trim();
        return $.evolve({ submitting: true }).run(
          EnrollCampaignCommand.make({
            params: { tenantId: $.props.tenantId, id: campaignId },
            payload: { email },
          }).pipe(
            Command.match({
              onSuccess: () =>
                CampaignsMessage.Succeeded({
                  text: "Recipient enrolled.",
                  resetForm: false,
                  enrolledCampaignId: campaignId,
                }),
              onFailure: (err) =>
                CampaignsMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        );
      },
      ConfirmedCancel: ({ campaignId }) =>
        $.run(
          CancelCampaignCommand.make({
            params: { tenantId: $.props.tenantId, id: campaignId },
          }).pipe(
            Command.match({
              onSuccess: () =>
                CampaignsMessage.Succeeded({
                  text: "Campaign enrollments cancelled.",
                  resetForm: false,
                }),
              onFailure: (err) =>
                CampaignsMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      Succeeded: ({ text, resetForm, enrolledCampaignId }) => {
        const nextEnrollByCampaign =
          enrolledCampaignId !== undefined
            ? Object.fromEntries(
                Object.entries($.model.enrollEmailByCampaign).filter(
                  ([key]) => key !== enrolledCampaignId,
                ),
              )
            : $.model.enrollEmailByCampaign;
        return $.send(
          ToastProvider,
          toast.success({ id: `camp-${text}`, title: text }),
        ).evolve({
          submitting: false,
          formError: "",
          enrollEmailByCampaign: nextEnrollByCampaign,
          ...(resetForm
            ? { name: "", trigger: "", subject: "", body: "", cursor: undefined }
            : {}),
        });
      },
      FormFailed: ({ message: formError }) =>
        $.evolve({ submitting: false, formError }),
      Failed: ({ message: description }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "camp-error",
            title: "Campaign error",
            description,
          }),
        ).evolve({ submitting: false }),
    }),
  view: (h, model) => {
    const moduleDisabled = isModuleDisabledFailure(h.queries.campaigns);
    return h.section.class("space-y-6 px-5 pb-8 md:px-7").children(
      PageHeader(h, {
        eyebrow: "Lifecycle messaging",
        title: "Email campaigns",
        description: "Create triggered email sequences and manage recipient enrollments.",
      }),
      AdminGate(
        h,
        { allowed: h.props.admin },
        !moduleDisabled
          ? SectionCard(
              h,
              {
                title: "Create campaign",
                description: "Define a campaign trigger and its initial email step.",
              },
              CommandFormView(
                h,
                {
                  submitting: model.submitting,
                  submitLabel: "Create campaign",
                  submittingLabel: "Creating...",
                  error: model.formError,
                  onSubmit: CampaignsMessage.SubmittedCreate(),
                },
                h.div.class("grid gap-4 sm:grid-cols-2").children(
                  Field(h).children(
                    FieldLabel(h)
                      .attr("for", "campaign-name")
                      .children("Campaign name"),
                    Input(h, {
                      props: { value: model.name, disabled: model.submitting },
                      onUpdate: ({ value }) =>
                        CampaignsMessage.UpdatedName({ value }),
                    }).attrs({
                      id: "campaign-name",
                      placeholder: "Welcome sequence",
                    }),
                  ),
                  Field(h).children(
                    FieldLabel(h)
                      .attr("for", "campaign-trigger")
                      .children("Trigger key"),
                    Input(h, {
                      props: { value: model.trigger, disabled: model.submitting },
                      onUpdate: ({ value }) =>
                        CampaignsMessage.UpdatedTrigger({ value }),
                    }).attrs({
                      id: "campaign-trigger",
                      placeholder: "user.signed_up",
                    }),
                  ),
                ),
                Field(h).children(
                  FieldLabel(h)
                    .attr("for", "campaign-subject")
                    .children("Email subject"),
                  Input(h, {
                    props: { value: model.subject, disabled: model.submitting },
                    onUpdate: ({ value }) =>
                      CampaignsMessage.UpdatedSubject({ value }),
                  }).attrs({
                    id: "campaign-subject",
                    placeholder: "Welcome to the workspace",
                  }),
                ),
                Field(h).children(
                  FieldLabel(h)
                    .attr("for", "campaign-body")
                    .children("Email body"),
                  Textarea(h, {
                    props: { value: model.body, disabled: model.submitting },
                    onUpdate: ({ value }) => CampaignsMessage.UpdatedBody({ value }),
                  }).attrs({ id: "campaign-body", placeholder: "Hi there..." }),
                ),
              ),
            )
          : undefined,
        h.queries.campaigns !== undefined
          ? SectionCard(
              h,
              {
                title: moduleDisabled ? "Module status" : "Campaigns",
                description: moduleDisabled
                  ? "Email campaigns is an optional module."
                  : "Enroll recipients or cancel a campaign for good.",
              },
              ListView(h, h.queries.campaigns, {
                emptyTitle: "No campaigns yet",
                emptyDescription: "Create your first campaign above.",
                onPage: (cursor) => CampaignsMessage.ChangedPage({ cursor }),
                render: (rows) =>
                  h.div.class("space-y-3").children(
                    rows.map((camp) =>
                      Card(h, { class: "gap-3 p-4" })
                        .key(camp.id)
                        .children(
                          h.div
                            .class("flex flex-wrap items-center justify-between gap-2")
                            .children(
                              h.div.children(
                                h.h3
                                  .class("text-sm font-semibold")
                                  .children(camp.name),
                                h.p
                                  .class("text-xs text-muted-foreground")
                                  .children(
                                    `Trigger: ${camp.trigger} (${camp.steps.length} step${camp.steps.length === 1 ? "" : "s"})`,
                                  ),
                              ),
                              camp.cancelledAt === null
                                ? Badge(h, { variant: "outline" }).children(
                                    camp.trigger,
                                  )
                                : Badge(h, { variant: "secondary" }).children(
                                    "Cancelled",
                                  ),
                            ),
                          camp.cancelledAt === null
                            ? h.form
                              .class("flex flex-wrap items-center gap-2")
                              .on(
                                "submit",
                                CampaignsMessage.SubmittedEnroll({
                                  campaignId: camp.id,
                                }),
                              )
                              .children(
                                Input(h, {
                                  props: {
                                    value:
                                      model.enrollEmailByCampaign[camp.id] ?? "",
                                    disabled: model.submitting,
                                  },
                                  onUpdate: ({ value }) =>
                                    CampaignsMessage.UpdatedEnrollEmail({
                                      campaignId: camp.id,
                                      value,
                                    }),
                                  class: "max-w-xs",
                                }).attrs({
                                  type: "email",
                                  required: "",
                                  "aria-label": `Recipient email for ${camp.name}`,
                                  placeholder: "recipient@example.com",
                                }),
                                Button(h, {
                                  size: "sm",
                                  props: {
                                    disabled: model.submitting,
                                    type: "submit",
                                  },
                                }).children("Enroll"),
                                ConfirmAction(h, {
                                  key: `cancel-camp-${camp.id}`,
                                  props: {
                                    label: "Cancel campaign",
                                    description:
                                      "Pending steps stop and nobody new is enrolled. This cannot be undone.",
                                  },
                                  onEmit: {
                                    Confirmed: () =>
                                      CampaignsMessage.ConfirmedCancel({
                                        campaignId: camp.id,
                                      }),
                                  },
                                }),
                              )
                            : undefined,
                        ),
                    ),
                  ),
              }),
            )
          : undefined,
      ),
    );
  },
});
