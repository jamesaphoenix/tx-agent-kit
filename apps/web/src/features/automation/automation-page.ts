import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AdminGate } from "@/components/shared/admin-gate";
import { CommandFormView } from "@/components/shared/command-form";
import { isModuleDisabledFailure, ListView } from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { formatErrorMessage } from "@/lib/errors";
import {
  AutomationHistoryQuery,
  AutomationsQuery,
  CreateAutomationCommand,
  PauseAutomationCommand,
} from "./queries";

const AutomationsMessage = UiSchema.TaggedEnum({
  UpdatedName: { value: Schema.String },
  UpdatedMinutes: { value: Schema.String },
  SubmittedCreate: {},
  ClickedToggle: { id: Schema.String, enabled: Schema.Boolean },
  ChangedPage: { cursor: Schema.String },
  SelectedHistory: { id: Schema.String },
  ChangedHistoryPage: { cursor: Schema.String },
  Succeeded: { text: Schema.String, resetForm: Schema.Boolean },
  FormFailed: { message: Schema.String },
  Failed: { message: Schema.String },
});

export const AutomationsPage = Html.component({
  name: "AutomationsPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    admin: Schema.Boolean,
  }),
  model: Schema.Struct({
    name: Schema.String,
    minutes: Schema.String,
    cursor: Schema.optional(Schema.String),
    selectedId: Schema.NullOr(Schema.String),
    historyCursor: Schema.optional(Schema.String),
    submitting: Schema.Boolean,
    formError: Schema.String,
  }),
  message: AutomationsMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    automations: {
      query: AutomationsQuery,
      args: ({ props, model }) =>
        props.admin
          ? { params: { tenantId: props.tenantId }, query: { cursor: model.cursor } }
          : undefined,
    },
    history: {
      query: AutomationHistoryQuery,
      args: ({ props, model }) =>
        props.admin && model.selectedId !== null
          ? {
              params: { tenantId: props.tenantId, id: model.selectedId },
              query: { cursor: model.historyCursor },
            }
          : undefined,
    },
  },
}).make({
  init: () => ({
    name: "",
    minutes: "60",
    selectedId: null,
    submitting: false,
    formError: "",
  }),
  head: () => [Head.title("Automations")],
  update: ($, message) =>
    AutomationsMessage.match(message, {
      UpdatedName: ({ value }) => $.evolve({ name: value, formError: "" }),
      UpdatedMinutes: ({ value }) => $.evolve({ minutes: value, formError: "" }),
      SubmittedCreate: () => {
        const name = $.model.name.trim();
        const mins = Number($.model.minutes);
        if (!name || !Number.isFinite(mins) || mins < 1) {
          return $.evolve({
            formError: "Provide a name and an interval of at least 1 minute.",
          });
        }
        return $.evolve({ submitting: true, formError: "" }).run(
          CreateAutomationCommand.make({
            params: { tenantId: $.props.tenantId },
            payload: {
              name,
              action: "notification",
              intervalMs: Math.round(mins) * 60000,
            },
          }).pipe(
            Command.match({
              onSuccess: () =>
                AutomationsMessage.Succeeded({
                  text: "Automation scheduled.",
                  resetForm: true,
                }),
              onFailure: (err) =>
                AutomationsMessage.FormFailed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        );
      },
      ClickedToggle: ({ id, enabled }) =>
        $.evolve({ submitting: true }).run(
          PauseAutomationCommand.make({
            params: { tenantId: $.props.tenantId, id },
            payload: { enabled },
          }).pipe(
            Command.match({
              onSuccess: () =>
                AutomationsMessage.Succeeded({
                  text: enabled ? "Automation resumed." : "Automation paused.",
                  resetForm: false,
                }),
              onFailure: (err) =>
                AutomationsMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      ChangedPage: ({ cursor }) => $.evolve({ cursor }),
      SelectedHistory: ({ id }) =>
        $.evolve({
          selectedId: $.model.selectedId === id ? null : id,
          historyCursor: undefined,
        }),
      ChangedHistoryPage: ({ cursor }) => $.evolve({ historyCursor: cursor }),
      Succeeded: ({ text, resetForm }) =>
        $.send(
          ToastProvider,
          toast.success({ id: `auto-${text}`, title: text }),
        ).evolve({
          submitting: false,
          formError: "",
          ...(resetForm ? { name: "", minutes: "60", cursor: undefined } : {}),
        }),
      FormFailed: ({ message: formError }) =>
        $.evolve({ submitting: false, formError }),
      Failed: ({ message: description }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "auto-error",
            title: "Automation error",
            description,
          }),
        ).evolve({ submitting: false }),
    }),
  view: (h, model) => {
    const moduleDisabled = isModuleDisabledFailure(h.queries.automations);
    return h.section.class("space-y-6 px-5 pb-8 md:px-7").children(
      PageHeader(h, {
        eyebrow: "Scheduled workflows",
        title: "Automations",
        description: "Schedule recurring organization notifications and inspect execution history.",
      }),
      AdminGate(
        h,
        { allowed: h.props.admin },
        !moduleDisabled
          ? SectionCard(
              h,
              {
                title: "Schedule notification",
                description: "Create a recurring interval automation.",
              },
              CommandFormView(
                h,
                {
                  submitting: model.submitting,
                  submitLabel: "Schedule notification",
                  submittingLabel: "Scheduling...",
                  error: model.formError,
                  onSubmit: AutomationsMessage.SubmittedCreate(),
                },
                h.div.class("grid gap-4 sm:grid-cols-2").children(
                  Field(h).children(
                    FieldLabel(h)
                      .attr("for", "automation-name")
                      .children("Automation name"),
                    Input(h, {
                      props: { value: model.name, disabled: model.submitting },
                      onUpdate: ({ value }) =>
                        AutomationsMessage.UpdatedName({ value }),
                    }).attrs({
                      id: "automation-name",
                      placeholder: "Hourly health digest",
                    }),
                  ),
                  Field(h).children(
                    FieldLabel(h)
                      .attr("for", "automation-minutes")
                      .children("Interval in minutes"),
                    Input(h, {
                      props: { value: model.minutes, disabled: model.submitting },
                      onUpdate: ({ value }) =>
                        AutomationsMessage.UpdatedMinutes({ value }),
                    }).attrs({
                      id: "automation-minutes",
                      type: "number",
                      min: "1",
                    }),
                  ),
                ),
              ),
            )
          : undefined,
        h.queries.automations !== undefined
          ? SectionCard(
              h,
              {
                title: moduleDisabled ? "Module status" : "Configured automations",
                description: moduleDisabled
                  ? "Automations is an optional module."
                  : "Pause, resume, or inspect recent execution runs.",
              },
              ListView(h, h.queries.automations, {
                emptyTitle: "No automations scheduled",
                emptyDescription:
                  "Create a scheduled notification automation above.",
                onPage: (cursor) => AutomationsMessage.ChangedPage({ cursor }),
                render: (rows) =>
                  h.div.class("space-y-3").children(
                    rows.map((item) =>
                      Card(h, { class: "gap-3 p-4" })
                        .key(item.id)
                        .children(
                          h.div
                            .class("flex flex-wrap items-center justify-between gap-3")
                            .children(
                              h.div.class("space-y-1").children(
                                h.div.class("flex items-center gap-2").children(
                                  h.span
                                    .class("text-sm font-semibold")
                                    .children(item.name),
                                  Badge(h, {
                                    variant: item.enabled
                                      ? "default"
                                      : "secondary",
                                  }).children(
                                    item.enabled ? "Enabled" : "Paused",
                                  ),
                                ),
                                h.p
                                  .class("text-xs text-muted-foreground")
                                  .children(
                                    `Every ${Math.round(item.intervalMs / 60000)} min`,
                                  ),
                              ),
                              h.div.class("flex items-center gap-2").children(
                                Button(h, {
                                  size: "sm",
                                  variant: "outline",
                                  onPress: AutomationsMessage.SelectedHistory({
                                    id: item.id,
                                  }),
                                }).children(
                                  model.selectedId === item.id
                                    ? "Hide runs"
                                    : "Run history",
                                ),
                                Button(h, {
                                  size: "sm",
                                  variant: "secondary",
                                  props: { disabled: model.submitting },
                                  onPress: AutomationsMessage.ClickedToggle({
                                    id: item.id,
                                    enabled: !item.enabled,
                                  }),
                                }).children(item.enabled ? "Pause" : "Resume"),
                              ),
                            ),
                          model.selectedId === item.id &&
                            h.queries.history !== undefined
                            ? h.div
                                .class("border-t border-border pt-3")
                                .children(
                                  ListView(h, h.queries.history, {
                                    emptyTitle: "No runs yet",
                                    onPage: (cursor) =>
                                      AutomationsMessage.ChangedHistoryPage({ cursor }),
                                    render: (runs) =>
                                      h.ul.class("space-y-1 text-xs").children(
                                        runs.map((run) =>
                                          h.li
                                            .key(run.id)
                                            .class(
                                              "flex items-center justify-between",
                                            )
                                            .children(
                                              h.span.children(run.status),
                                              h.span
                                                .class("text-muted-foreground")
                                                .children(
                                                  new Date(
                                                    run.createdAt,
                                                  ).toLocaleString(),
                                                ),
                                            ),
                                        ),
                                      ),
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
