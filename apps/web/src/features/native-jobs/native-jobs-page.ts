import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/shared/command-form";
import { ConfirmAction } from "@/components/shared/confirm-action";
import { ListView, QueryView } from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast, ToastProvider } from "@/components/ui/sonner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatErrorMessage } from "@/lib/errors";
import {
  ApproveNativeBudgetCommand,
  CancelNativeJobCommand,
  NativeBudgetQuery,
  NativeDeliveriesQuery,
  NativeJobDetailQuery,
  NativeJobsQuery,
  ReconcileNativeUsageCommand,
  RejectNativeBudgetCommand,
  ReplayNativeDeliveryCommand,
} from "./queries";

const NativeJobsMessage = UiSchema.TaggedEnum({
  ChangedJobsPage: { cursor: Schema.String },
  ChangedDeliveriesPage: { cursor: Schema.String },
  SelectedJob: { jobId: Schema.String },
  UpdatedBudgetAmount: { value: Schema.String },
  UpdatedActionId: { value: Schema.String },
  UpdatedActualCredits: { value: Schema.String },
  UpdatedEvidence: { value: Schema.String },
  SubmittedApprove: {
    jobId: Schema.String,
    requestId: Schema.String,
    expectedRevision: Schema.Number,
    defaultCredits: Schema.Number,
  },
  ClickedReject: {
    jobId: Schema.String,
    requestId: Schema.String,
    expectedRevision: Schema.Number,
  },
  SubmittedReconcile: { jobId: Schema.String },
  ConfirmedCancelJob: { jobId: Schema.String },
  ClickedReplayDelivery: { id: Schema.String },
  Succeeded: { text: Schema.String },
  FormFailed: { message: Schema.String },
  Failed: { message: Schema.String },
});

export const NativeJobsPage = Html.component({
  name: "NativeJobsPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    admin: Schema.Boolean,
    initialJobId: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({
    jobsCursor: Schema.optional(Schema.String),
    deliveriesCursor: Schema.optional(Schema.String),
    selectedJobId: Schema.NullOr(Schema.String),
    budgetAmount: Schema.String,
    actionId: Schema.String,
    actualCredits: Schema.String,
    evidence: Schema.String,
    busy: Schema.Boolean,
    error: Schema.String,
  }),
  message: NativeJobsMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    jobs: {
      query: NativeJobsQuery,
      args: ({ props, model }) => ({
        params: { tenantId: props.tenantId },
        query: { cursor: model.jobsCursor },
      }),
    },
    // Has its own query, because a selected or linked job can be on another page.
    activeJob: {
      query: NativeJobDetailQuery,
      args: ({ props, model, queries }) => {
        const list =
          queries.jobs._tag === "Success" ? queries.jobs.value.items : [];
        const id =
          model.selectedJobId ??
          props.initialJobId ??
          list.find((j) => j.billingMode === "metered")?.id ??
          list[0]?.id;
        return id === undefined ? undefined : { tenantId: props.tenantId, id };
      },
    },
    budget: {
      query: NativeBudgetQuery,
      args: ({ props, queries }) =>
        queries.activeJob?._tag === "Success" &&
        queries.activeJob.value.billingMode === "metered"
          ? { tenantId: props.tenantId, id: queries.activeJob.value.id }
          : undefined,
    },
    deliveries: {
      query: NativeDeliveriesQuery,
      args: ({ props, model }) =>
        props.admin
          ? {
              params: { tenantId: props.tenantId },
              query: { cursor: model.deliveriesCursor },
            }
          : undefined,
    },
  },
}).make({
  init: ($) => ({
    selectedJobId: $.props.initialJobId ?? null,
    budgetAmount: "",
    actionId: "",
    actualCredits: "",
    evidence: "",
    busy: false,
    error: "",
  }),
  head: () => [Head.title("Native jobs")],
  update: ($, message) =>
    NativeJobsMessage.match(message, {
      ChangedJobsPage: ({ cursor }) => $.evolve({ jobsCursor: cursor }),
      ChangedDeliveriesPage: ({ cursor }) => $.evolve({ deliveriesCursor: cursor }),
      SelectedJob: ({ jobId }) =>
        $.evolve({ selectedJobId: jobId, budgetAmount: "", error: "" }),
      UpdatedBudgetAmount: ({ value }) =>
        $.evolve({ budgetAmount: value, error: "" }),
      UpdatedActionId: ({ value }) => $.evolve({ actionId: value, error: "" }),
      UpdatedActualCredits: ({ value }) =>
        $.evolve({ actualCredits: value, error: "" }),
      UpdatedEvidence: ({ value }) => $.evolve({ evidence: value, error: "" }),
      SubmittedApprove: ({
        jobId,
        requestId,
        expectedRevision,
        defaultCredits,
      }) => {
        const parsed =
          $.model.budgetAmount.trim().length > 0
            ? Number($.model.budgetAmount)
            : defaultCredits;
        if (!Number.isInteger(parsed) || parsed < defaultCredits) {
          return $.evolve({
            error: `Approved budget must be at least ${defaultCredits} credits.`,
          });
        }
        return $.evolve({ busy: true, error: "" }).run(
          ApproveNativeBudgetCommand.make({
            params: { tenantId: $.props.tenantId, id: jobId },
            payload: {
              requestId,
              expectedRevision,
              newBudgetCredits: parsed,
            },
          }).pipe(
            Command.match({
              onSuccess: () =>
                NativeJobsMessage.Succeeded({
                  text: "Budget approved and job resumed.",
                }),
              onFailure: (err) =>
                NativeJobsMessage.FormFailed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        );
      },
      ClickedReject: ({ jobId, requestId, expectedRevision }) =>
        $.evolve({ busy: true, error: "" }).run(
          RejectNativeBudgetCommand.make({
            params: { tenantId: $.props.tenantId, id: jobId },
            payload: { requestId, expectedRevision },
          }).pipe(
            Command.match({
              onSuccess: () =>
                NativeJobsMessage.Succeeded({
                  text: "Budget request rejected and job cancelled.",
                }),
              onFailure: (err) =>
                NativeJobsMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      SubmittedReconcile: ({ jobId }) => {
        const actual = Number($.model.actualCredits);
        if (
          !$.model.actionId.trim() ||
          !$.model.evidence.trim() ||
          !Number.isInteger(actual) ||
          actual < 0
        ) {
          return $.evolve({
            error: "Action ID, verified credits, and evidence are required.",
          });
        }
        return $.evolve({ busy: true, error: "" }).run(
          ReconcileNativeUsageCommand.make({
            params: { tenantId: $.props.tenantId, id: jobId },
            payload: {
              actionId: $.model.actionId.trim(),
              actualCredits: actual,
              evidence: $.model.evidence.trim(),
            },
          }).pipe(
            Command.match({
              onSuccess: () =>
                NativeJobsMessage.Succeeded({
                  text: "Verified usage reconciled.",
                }),
              onFailure: (err) =>
                NativeJobsMessage.FormFailed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        );
      },
      ConfirmedCancelJob: ({ jobId }) =>
        $.evolve({ busy: true, error: "" }).run(
          CancelNativeJobCommand.make({
            params: { tenantId: $.props.tenantId, id: jobId },
          }).pipe(
            Command.match({
              onSuccess: () =>
                NativeJobsMessage.Succeeded({ text: "Native job cancelled." }),
              onFailure: (err) =>
                NativeJobsMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      ClickedReplayDelivery: ({ id }) =>
        $.evolve({ busy: true, error: "" }).run(
          ReplayNativeDeliveryCommand.make({
            params: { tenantId: $.props.tenantId, id },
          }).pipe(
            Command.match({
              onSuccess: () =>
                NativeJobsMessage.Succeeded({
                  text: "Delivery queued for replay.",
                }),
              onFailure: (err) =>
                NativeJobsMessage.Failed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      Succeeded: ({ text }) =>
        $.send(
          ToastProvider,
          toast.success({ id: `nj-${text}`, title: text }),
        ).evolve({
          busy: false,
          error: "",
          actionId: "",
          actualCredits: "",
          evidence: "",
        }),
      FormFailed: ({ message: error }) => $.evolve({ busy: false, error }),
      Failed: ({ message: description }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "nj-error",
            title: "Native job action failed",
            description,
          }),
        ).evolve({ busy: false }),
    }),
  view: (h, model) => {
    const activeJob =
      h.queries.activeJob?._tag === "Success"
        ? h.queries.activeJob.value
        : undefined;

    return h.section.class("space-y-6 px-5 pb-8 md:px-7").children(
      PageHeader(h, {
        eyebrow: "Native execution",
        title: "Native jobs",
        description:
          "Track rendering and agent-runtime jobs, metered budgets, and event deliveries.",
      }),
      SectionCard(
        h,
        {
          title: "Jobs",
          description:
            "Select a job to inspect its metered budget, approval requests, and metered actions.",
        },
        ListView(h, h.queries.jobs, {
          emptyTitle: "No native jobs yet",
          emptyDescription:
            "Rendering and agent-runtime jobs appear here once requested.",
          onPage: (cursor) => NativeJobsMessage.ChangedJobsPage({ cursor }),
          render: (rows) =>
            h.div.class("grid gap-3 md:grid-cols-2").children(
              rows.map((job) =>
                Card(h, {
                  class:
                    job.id === activeJob?.id
                      ? "gap-2 p-4 ring-2 ring-primary/40"
                      : "gap-2 p-4",
                })
                  .key(job.id)
                  .children(
                    h.div
                      .class("flex flex-wrap items-center justify-between gap-2")
                      .children(
                        Button(h, {
                          variant: "link",
                          class: "h-auto p-0 font-semibold",
                          onPress: NativeJobsMessage.SelectedJob({
                            jobId: job.id,
                          }),
                        }).children(job.kind),
                        Badge(h, { variant: "secondary" }).children(job.status),
                      ),
                    h.p
                      .class("text-xs text-muted-foreground")
                      .children(
                        `${job.target} · ${job.billingMode === "metered" ? "Metered budget" : "Fixed price"}: ${job.credits} credits`,
                      ),
                    h.props.admin &&
                      job.status !== "cancelled" &&
                      job.status !== "succeeded"
                      ? h.div.class("pt-1").children(
                          ConfirmAction(h, {
                            key: `cancel-job-${job.id}`,
                            props: {
                              label: "Cancel job",
                              size: "xs",
                              description:
                                "Verified metered usage remains billed when a job is cancelled.",
                            },
                            onEmit: {
                              Confirmed: () =>
                                NativeJobsMessage.ConfirmedCancelJob({
                                  jobId: job.id,
                                }),
                            },
                          }),
                        )
                      : undefined,
                  ),
              ),
            ),
        }),
      ),
      activeJob &&
        activeJob.billingMode === "metered" &&
        h.queries.budget !== undefined
        ? SectionCard(
            h,
            {
              title: `Credit budget: ${activeJob.kind}`,
              description:
                "Budget approvals preserve the original execution deadline.",
            },
            QueryView(h, h.queries.budget, {
              render: (details) => {
                const pending = details.requests.find(
                  (r) => r.status === "pending",
                );
                return h.div.class("space-y-5").children(
                  h.dl.class("grid grid-cols-3 gap-4 text-sm").children(
                    h.div.children(
                      h.dt
                        .class("text-xs text-muted-foreground")
                        .children("Reserved"),
                      h.dd
                        .class("text-lg font-semibold tabular-nums")
                        .children(String(details.budget.limitCredits)),
                    ),
                    h.div.children(
                      h.dt
                        .class("text-xs text-muted-foreground")
                        .children("Spent"),
                      h.dd
                        .class("text-lg font-semibold tabular-nums")
                        .children(String(details.budget.spentCredits)),
                    ),
                    h.div.children(
                      h.dt
                        .class("text-xs text-muted-foreground")
                        .children("In progress"),
                      h.dd
                        .class("text-lg font-semibold tabular-nums")
                        .children(String(details.budget.allocatedCredits)),
                    ),
                  ),
                  pending && h.props.admin
                    ? CommandFormView(
                        h,
                        {
                          submitting: model.busy,
                          submitLabel: "Reserve and resume",
                          submittingLabel: "Approving...",
                          error: model.error,
                          onSubmit: NativeJobsMessage.SubmittedApprove({
                            jobId: activeJob.id,
                            requestId: pending.id,
                            expectedRevision: pending.expectedRevision,
                            defaultCredits: pending.requestedBudgetCredits,
                          }),
                          footerExtra: Button(h, {
                            variant: "destructive",
                            props: { disabled: model.busy },
                            onPress: NativeJobsMessage.ClickedReject({
                              jobId: activeJob.id,
                              requestId: pending.id,
                              expectedRevision: pending.expectedRevision,
                            }),
                          }).children("Reject and cancel"),
                        },
                        Field(h).children(
                          FieldLabel(h)
                            .attr("for", "new-budget")
                            .children("Approve total budget"),
                          Input(h, {
                            props: {
                              value:
                                model.budgetAmount ||
                                String(pending.requestedBudgetCredits),
                              disabled: model.busy,
                            },
                            onUpdate: ({ value }) =>
                              NativeJobsMessage.UpdatedBudgetAmount({ value }),
                          }).attrs({
                            id: "new-budget",
                            type: "number",
                            min: String(pending.requestedBudgetCredits),
                            step: "1",
                          }),
                        ),
                      )
                    : undefined,
                  details.budget.status === "reconciliation" && h.props.admin
                    ? CommandFormView(
                        h,
                        {
                          submitting: model.busy,
                          submitLabel: "Reconcile verified usage",
                          error: model.error,
                          onSubmit: NativeJobsMessage.SubmittedReconcile({
                            jobId: activeJob.id,
                          }),
                        },
                        Field(h).children(
                          FieldLabel(h)
                            .attr("for", "action-id")
                            .children("Action ID"),
                          Input(h, {
                            props: {
                              value: model.actionId,
                              disabled: model.busy,
                            },
                            onUpdate: ({ value }) =>
                              NativeJobsMessage.UpdatedActionId({ value }),
                          }).attr("id", "action-id"),
                        ),
                        Field(h).children(
                          FieldLabel(h)
                            .attr("for", "actual-credits")
                            .children("Verified credits"),
                          Input(h, {
                            props: {
                              value: model.actualCredits,
                              disabled: model.busy,
                            },
                            onUpdate: ({ value }) =>
                              NativeJobsMessage.UpdatedActualCredits({ value }),
                          }).attrs({
                            id: "actual-credits",
                            type: "number",
                            min: "0",
                          }),
                        ),
                        Field(h).children(
                          FieldLabel(h)
                            .attr("for", "usage-evidence")
                            .children("Provider evidence reference"),
                          Input(h, {
                            props: {
                              value: model.evidence,
                              disabled: model.busy,
                            },
                            onUpdate: ({ value }) =>
                              NativeJobsMessage.UpdatedEvidence({ value }),
                          }).attr("id", "usage-evidence"),
                        ),
                      )
                    : undefined,
                  details.actions.length > 0
                    ? h.ul.class("divide-y divide-border text-sm").children(
                        details.actions.map((action) =>
                          h.li
                            .key(action.actionId)
                            .class(
                              "flex items-center justify-between gap-2 py-2",
                            )
                            .children(
                              h.span
                                .class("font-mono text-xs")
                                .children(
                                  `${action.actionId} (${action.operation})`,
                                ),
                              Badge(h, { variant: "outline" }).children(
                                action.actualCredits !== null
                                  ? `${action.state} · ${action.actualCredits} cr`
                                  : action.state,
                              ),
                            ),
                        ),
                      )
                    : undefined,
                );
              },
            }),
          )
        : undefined,
      h.queries.deliveries !== undefined
        ? SectionCard(
            h,
            {
              title: "Native event deliveries",
              description:
                "Outbox deliveries routed to rendering and agent-runtime workers.",
            },
            ListView(h, h.queries.deliveries, {
              emptyTitle: "No native deliveries",
              emptyDescription:
                "Outbox deliveries targeting native consumers appear here.",
              onPage: (cursor) => NativeJobsMessage.ChangedDeliveriesPage({ cursor }),
              render: (rows) =>
                Table(h).children(
                  TableHeader(h).children(
                    TableRow(h).children(
                      TableHead(h).children("Delivery"),
                      TableHead(h).children("Consumer"),
                      TableHead(h).children("Status"),
                      TableHead(h).children("Attempts"),
                      TableHead(h).children("Actions"),
                    ),
                  ),
                  TableBody(h).children(
                    rows.map((del) =>
                      TableRow(h)
                        .key(del.id)
                        .children(
                          TableCell(h, { class: "font-mono text-xs" }).children(
                            del.id,
                          ),
                          TableCell(h).children(del.consumer),
                          TableCell(h).children(
                            Badge(h, {
                              variant:
                                del.status === "dead"
                                  ? "destructive"
                                  : "secondary",
                              class: "capitalize",
                            }).children(del.status),
                          ),
                          TableCell(h).children(String(del.attempts)),
                          TableCell(h).children(
                            Button(h, {
                              size: "xs",
                              variant: "outline",
                              props: { disabled: model.busy },
                              onPress: NativeJobsMessage.ClickedReplayDelivery({
                                id: del.id,
                              }),
                            }).children("Replay"),
                          ),
                        ),
                    ),
                  ),
                ),
            }),
          )
        : undefined,
    );
  },
});
