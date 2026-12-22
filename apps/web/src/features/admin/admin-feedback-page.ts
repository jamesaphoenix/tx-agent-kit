import {
  FeedbackHubSourceSchema,
  FeedbackSinceWindowSchema,
  FeedbackTriageStatusSchema,
} from "@tx-agent-kit/application/api";
import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AdminGate } from "@/components/shared/admin-gate";
import { PaginationBar, QueryView, SEARCH_PAUSE } from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ToastProvider, toast } from "@/components/ui/sonner";
import { Switch } from "@/components/ui/switch";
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
  AdminFeedbackItemsQuery,
  AdminFeedbackRankingsQuery,
  AdminFeedbackSummaryQuery,
  UpdateAdminFeedbackTriageCommand,
} from "./queries";

const TriageDraftSchema = Schema.Struct({
  status: FeedbackTriageStatusSchema,
  triageNote: Schema.String,
  linearIssueUrl: Schema.String,
});
type TriageDraft = typeof TriageDraftSchema.Type;

const AdminFeedbackMessage = UiSchema.TaggedEnum({
  ChangedSince: { since: FeedbackSinceWindowSchema },
  ToggledRedactPii: { checked: Schema.Boolean },
  ChangedSource: { value: Schema.String },
  ChangedStatusFilter: { value: Schema.String },
  ChangedSentiment: { value: Schema.String },
  UpdatedSearch: { value: Schema.String },
  OpenedNextPage: { cursor: Schema.String },
  OpenedPreviousPage: {},
  EditedTriageStatus: {
    key: Schema.String,
    status: FeedbackTriageStatusSchema,
    fallbackNote: Schema.String,
    fallbackLinear: Schema.String,
  },
  EditedTriageNote: {
    key: Schema.String,
    value: Schema.String,
    fallbackStatus: FeedbackTriageStatusSchema,
    fallbackLinear: Schema.String,
  },
  EditedLinearUrl: {
    key: Schema.String,
    value: Schema.String,
    fallbackStatus: FeedbackTriageStatusSchema,
    fallbackNote: Schema.String,
  },
  SubmittedTriage: {
    source: FeedbackHubSourceSchema,
    id: Schema.String,
    status: FeedbackTriageStatusSchema,
    triageNote: Schema.String,
    linearIssueUrl: Schema.String,
  },
  TriageSucceeded: { key: Schema.String },
  TriageFailed: { key: Schema.String, message: Schema.String },
});

const SOURCE_LABELS: Readonly<Record<string, string>> = {
  feature_request: "Feature request",
  support_report: "In-app report",
  email_exit: "Email feedback",
  stripe_cancel: "Stripe cancel",
};

function formatSourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}

function sentimentBadgeVariant(
  sentiment: "positive" | "neutral" | "negative",
): "default" | "secondary" | "destructive" {
  if (sentiment === "negative") return "destructive";
  if (sentiment === "positive") return "default";
  return "secondary";
}

function parseSinceWindow(
  raw: string | undefined,
): typeof FeedbackSinceWindowSchema.Type {
  if (raw === "7d" || raw === "30d" || raw === "90d" || raw === "all") {
    return raw;
  }
  return "30d";
}

function parseTriageStatus(
  raw: string,
): typeof FeedbackTriageStatusSchema.Type {
  if (
    raw === "new" ||
    raw === "reviewed" ||
    raw === "resolved" ||
    raw === "ignored"
  ) {
    return raw;
  }
  return "new";
}

export const AdminFeedbackPage = Html.component({
  name: "AdminFeedbackPage",
  props: Schema.Struct({
    systemAdmin: Schema.Boolean,
    initialSince: Schema.optional(Schema.String),
    initialSource: Schema.optional(Schema.String),
    initialStatus: Schema.optional(Schema.String),
    initialSentiment: Schema.optional(Schema.String),
    initialQuery: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({
    since: FeedbackSinceWindowSchema,
    redactPii: Schema.Boolean,
    source: Schema.String,
    statusFilter: Schema.String,
    sentiment: Schema.String,
    search: Schema.String,
    /** The cursor of every page opened after the first. This API gives no cursor back. */
    cursors: Schema.Array(Schema.String),
    drafts: Schema.Record(Schema.String, TriageDraftSchema),
    savingKey: Schema.NullOr(Schema.String),
  }),
  message: AdminFeedbackMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    summary: {
      query: AdminFeedbackSummaryQuery,
      args: ({ props, model }) =>
        props.systemAdmin
          ? { since: model.since, redactPii: model.redactPii }
          : undefined,
    },
    items: {
      query: AdminFeedbackItemsQuery,
      debounce: SEARCH_PAUSE,
      args: ({ props, model }) =>
        props.systemAdmin
          ? {
              since: model.since,
              source: model.source,
              status: model.statusFilter,
              sentiment: model.sentiment,
              q: model.search,
              cursor: model.cursors.at(-1),
              redactPii: model.redactPii,
            }
          : undefined,
    },
    rankings: {
      query: AdminFeedbackRankingsQuery,
      args: ({ props, model }) =>
        props.systemAdmin ? { since: model.since } : undefined,
    },
  },
}).make({
  init: ($) => ({
    since: parseSinceWindow($.props.initialSince),
    redactPii: false,
    source: $.props.initialSource ?? "",
    statusFilter: $.props.initialStatus ?? "",
    sentiment: $.props.initialSentiment ?? "",
    search: $.props.initialQuery ?? "",
    cursors: [],
    drafts: {},
    savingKey: null,
  }),
  head: () => [Head.title("Feedback Hub")],
  update: ($, message) =>
    AdminFeedbackMessage.match(message, {
      ToggledRedactPii: ({ checked }) => $.evolve({ redactPii: checked }),
      // A cursor belongs to one search and set of filters, so each change starts at the first page.
      ChangedSince: ({ since }) => $.evolve({ since, cursors: [] }),
      ChangedSource: ({ value }) => $.evolve({ source: value, cursors: [] }),
      ChangedStatusFilter: ({ value }) => $.evolve({ statusFilter: value, cursors: [] }),
      ChangedSentiment: ({ value }) => $.evolve({ sentiment: value, cursors: [] }),
      UpdatedSearch: ({ value }) => $.evolve({ search: value, cursors: [] }),
      OpenedNextPage: ({ cursor }) => $.evolve({ cursors: [...$.model.cursors, cursor] }),
      OpenedPreviousPage: () => $.evolve({ cursors: $.model.cursors.slice(0, -1) }),
      EditedTriageStatus: ({ key, status, fallbackNote, fallbackLinear }) => {
        const current = $.model.drafts[key];
        const nextDraft: TriageDraft = {
          status,
          triageNote: current?.triageNote ?? fallbackNote,
          linearIssueUrl: current?.linearIssueUrl ?? fallbackLinear,
        };
        return $.evolve({
          drafts: { ...$.model.drafts, [key]: nextDraft },
        });
      },
      EditedTriageNote: ({ key, value, fallbackStatus, fallbackLinear }) => {
        const current = $.model.drafts[key];
        const nextDraft: TriageDraft = {
          status: current?.status ?? fallbackStatus,
          triageNote: value,
          linearIssueUrl: current?.linearIssueUrl ?? fallbackLinear,
        };
        return $.evolve({
          drafts: { ...$.model.drafts, [key]: nextDraft },
        });
      },
      EditedLinearUrl: ({ key, value, fallbackStatus, fallbackNote }) => {
        const current = $.model.drafts[key];
        const nextDraft: TriageDraft = {
          status: current?.status ?? fallbackStatus,
          triageNote: current?.triageNote ?? fallbackNote,
          linearIssueUrl: value,
        };
        return $.evolve({
          drafts: { ...$.model.drafts, [key]: nextDraft },
        });
      },
      SubmittedTriage: ({
        source,
        id,
        status,
        triageNote,
        linearIssueUrl,
      }) => {
        const key = `${source}:${id}`;
        const trimmedNote = triageNote.trim();
        const trimmedLinear = linearIssueUrl.trim();
        return $.evolve({ savingKey: key }).run(
          UpdateAdminFeedbackTriageCommand.make({
            params: { source, id },
            payload: {
              status,
              triageNote: trimmedNote.length > 0 ? trimmedNote : null,
              linearIssueUrl: trimmedLinear.length > 0 ? trimmedLinear : null,
            },
          }).pipe(
            Command.match({
              onSuccess: () => AdminFeedbackMessage.TriageSucceeded({ key }),
              onFailure: (err) =>
                AdminFeedbackMessage.TriageFailed({
                  key,
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        );
      },
      TriageSucceeded: ({ key }) => {
        const remaining = Object.fromEntries(
          Object.entries($.model.drafts).filter(([k]) => k !== key),
        );
        return $.send(
          ToastProvider,
          toast.success({
            id: `triage-${key}`,
            title: "Triage saved",
          }),
        ).evolve({
          savingKey: null,
          drafts: remaining,
        });
      },
      TriageFailed: ({ key, message: error }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: `triage-error-${key}`,
            title: "Failed to save triage",
            description: error,
          }),
        ).evolve({ savingKey: null }),
    }),
  view: (h, model) =>
    h.section.class("space-y-6 px-5 pb-8 md:px-7").children(
      PageHeader(h, {
        eyebrow: "Feedback Growth Hub",
        title: "Feedback Hub",
        description:
          "Unified triage queue, response-rate scorecard, and ratings rankings across every feedback channel.",
        actions: h.div.class("flex flex-wrap items-center gap-3").children(
          NativeSelect(h, {
            size: "sm",
            value: model.since,
            onChange: ({ value }) =>
              AdminFeedbackMessage.ChangedSince({
                since: parseSinceWindow(value),
              }),
          })
            .attr("aria-label", "Time window")
            .children(
              NativeSelectOption(h).attr("value", "7d").children("Last 7 days"),
              NativeSelectOption(h)
                .attr("value", "30d")
                .children("Last 30 days"),
              NativeSelectOption(h)
                .attr("value", "90d")
                .children("Last 90 days"),
              NativeSelectOption(h).attr("value", "all").children("All time"),
            ),
          h.label
            .class("inline-flex items-center gap-2 text-xs text-muted-foreground")
            .children(
              Switch(h, {
                size: "sm",
                props: { checked: model.redactPii },
                onToggle: ({ checked }) =>
                  AdminFeedbackMessage.ToggledRedactPii({ checked }),
              }).attr("aria-label", "Redact PII"),
              "Redact PII",
            ),
        ),
      }),
      AdminGate(
        h,
        {
          allowed: h.props.systemAdmin,
          message:
            "System administrator access is required to inspect and triage product feedback.",
        },
        h.queries.summary !== undefined
          ? QueryView(h, h.queries.summary, {
              render: (summary) =>
                h.div.class("space-y-6").children(
                  // KPI Strip
                  h.div
                    .class("grid gap-4 sm:grid-cols-2 lg:grid-cols-4")
                    .children(
                      Card(h, { class: "gap-1 p-4" }).children(
                        h.p
                          .class("text-xs text-muted-foreground")
                          .children("Total items"),
                        h.p
                          .class("text-2xl font-semibold tabular-nums")
                          .children(String(summary.totals.totalItems)),
                      ),
                      Card(h, { class: "gap-1 p-4" }).children(
                        h.p
                          .class("text-xs text-muted-foreground")
                          .children("Untriaged (new)"),
                        h.p
                          .class("text-2xl font-semibold tabular-nums")
                          .children(String(summary.totals.untriagedCount)),
                      ),
                      Card(h, { class: "gap-1 p-4" }).children(
                        h.p
                          .class("text-xs text-muted-foreground")
                          .children("Negative signals"),
                        h.p
                          .class("text-2xl font-semibold tabular-nums")
                          .children(String(summary.totals.bySentiment.negative)),
                      ),
                      Card(h, { class: "gap-1 p-4" }).children(
                        h.p
                          .class("text-xs text-muted-foreground")
                          .children("Positive signals"),
                        h.p
                          .class("text-2xl font-semibold tabular-nums")
                          .children(String(summary.totals.bySentiment.positive)),
                      ),
                    ),
                  // Response-rate scorecard
                  SectionCard(
                    h,
                    {
                      title: "Response-rate scorecard",
                      description:
                        "Completion and triage coverage across active feedback channels.",
                    },
                    summary.responseRates.length === 0
                      ? h.p
                          .class("text-sm text-muted-foreground")
                          .children("No response-rate data yet.")
                      : Table(h).children(
                          TableHeader(h).children(
                            TableRow(h).children(
                              TableHead(h).children("Channel"),
                              TableHead(h).children("Answered"),
                              TableHead(h).children("Asked"),
                              TableHead(h).children("Rate"),
                            ),
                          ),
                          TableBody(h).children(
                            summary.responseRates.map((rate) =>
                              TableRow(h)
                                .key(rate.channel)
                                .children(
                                  TableCell(h, {
                                    class: "font-medium",
                                  }).children(rate.label),
                                  TableCell(h, {
                                    class: "tabular-nums",
                                  }).children(String(rate.answered)),
                                  TableCell(h, {
                                    class: "tabular-nums",
                                  }).children(String(rate.asked)),
                                  TableCell(h, {
                                    class: "font-medium tabular-nums",
                                  }).children(`${rate.ratePercent}%`),
                                ),
                            ),
                          ),
                        ),
                  ),
                ),
            })
          : undefined,
        // Ratings rankings table
        SectionCard(
          h,
          {
            title: "Ratings rankings",
            description:
              "Aggregated 1 to 5 star ratings and reason tags across features and AI surfaces.",
          },
          h.queries.rankings !== undefined
            ? QueryView(h, h.queries.rankings, {
                isEmpty: (data) => data.items.length === 0,
                emptyTitle: "No ratings yet",
                emptyDescription:
                  "Submit item or AI ratings via /api/feedback/ratings to populate rankings.",
                render: (rankings) =>
                  Table(h).children(
                    TableHeader(h).children(
                      TableRow(h).children(
                        TableHead(h).children("Target"),
                        TableHead(h).children("Votes"),
                        TableHead(h).children("Average"),
                        TableHead(h).children("Positive"),
                        TableHead(h).children("7d Votes"),
                        TableHead(h).children("Reason tags"),
                      ),
                    ),
                    TableBody(h).children(
                      rankings.items.map((item) => {
                        const tags = Object.entries(item.reasonTags)
                          .sort((a, b) => b[1] - a[1])
                          .map(([tag, count]) => `${tag} (${count})`)
                          .join(", ");
                        return TableRow(h)
                          .key(item.key)
                          .children(
                            TableCell(h, { class: "font-medium" }).children(
                              item.label,
                            ),
                            TableCell(h, { class: "tabular-nums" }).children(
                              String(item.votes),
                            ),
                            TableCell(h, { class: "tabular-nums" }).children(
                              `${item.averageRating} / 5`,
                            ),
                            TableCell(h, { class: "tabular-nums" }).children(
                              `${item.positiveRatePercent}%`,
                            ),
                            TableCell(h, { class: "tabular-nums" }).children(
                              String(item.recentVotes7d),
                            ),
                            TableCell(h, {
                              class: "text-xs text-muted-foreground",
                            }).children(tags || "None"),
                          );
                      }),
                    ),
                  ),
              })
            : undefined,
        ),
        // Unified feedback triage queue
        SectionCard(
          h,
          {
            title: "Unified feedback queue",
            description:
              "Filter across sources and triage items inline with status, notes, and Linear issue links.",
          },
          h.div.class("space-y-4").children(
            h.div.class("grid gap-3 sm:grid-cols-2 lg:grid-cols-4").children(
              NativeSelect(h, {
                size: "sm",
                value: model.source,
                onChange: ({ value }) =>
                  AdminFeedbackMessage.ChangedSource({ value }),
              })
                .attr("aria-label", "Filter by source")
                .children(
                  NativeSelectOption(h).attr("value", "").children("All sources"),
                  NativeSelectOption(h)
                    .attr("value", "support_report")
                    .children("In-app reports"),
                  NativeSelectOption(h)
                    .attr("value", "feature_request")
                    .children("Feature requests"),
                  NativeSelectOption(h)
                    .attr("value", "email_exit")
                    .children("Email feedback"),
                  NativeSelectOption(h)
                    .attr("value", "stripe_cancel")
                    .children("Stripe cancellations"),
                ),
              NativeSelect(h, {
                size: "sm",
                value: model.statusFilter,
                onChange: ({ value }) =>
                  AdminFeedbackMessage.ChangedStatusFilter({ value }),
              })
                .attr("aria-label", "Filter by status")
                .children(
                  NativeSelectOption(h).attr("value", "").children("All statuses"),
                  NativeSelectOption(h).attr("value", "new").children("New"),
                  NativeSelectOption(h)
                    .attr("value", "reviewed")
                    .children("Reviewed"),
                  NativeSelectOption(h)
                    .attr("value", "resolved")
                    .children("Resolved"),
                  NativeSelectOption(h)
                    .attr("value", "ignored")
                    .children("Ignored"),
                ),
              NativeSelect(h, {
                size: "sm",
                value: model.sentiment,
                onChange: ({ value }) =>
                  AdminFeedbackMessage.ChangedSentiment({ value }),
              })
                .attr("aria-label", "Filter by sentiment")
                .children(
                  NativeSelectOption(h)
                    .attr("value", "")
                    .children("All sentiments"),
                  NativeSelectOption(h)
                    .attr("value", "negative")
                    .children("Negative"),
                  NativeSelectOption(h)
                    .attr("value", "neutral")
                    .children("Neutral"),
                  NativeSelectOption(h)
                    .attr("value", "positive")
                    .children("Positive"),
                ),
              Input(h, {
                props: { value: model.search },
                onUpdate: ({ value }) =>
                  AdminFeedbackMessage.UpdatedSearch({ value }),
              }).attrs({
                "aria-label": "Search feedback items",
                placeholder: "Search summary, email, category...",
              }),
            ),
            h.queries.items !== undefined
              ? QueryView(h, h.queries.items, {
                  isEmpty: (data) => data.items.length === 0,
                  emptyTitle: "No matching feedback items",
                  emptyDescription:
                    "Adjust your filters or time window to see other items.",
                  render: (list) =>
                    h.div.class("space-y-3").children(
                      list.items.map((item) => {
                        const key = `${item.source}:${item.id}`;
                        const draft = model.drafts[key];
                        const draftStatus = draft?.status ?? item.status;
                        const draftNote =
                          draft?.triageNote ?? (item.triageNote ?? "");
                        const draftLinear =
                          draft?.linearIssueUrl ?? (item.linearIssueUrl ?? "");
                        const saving = model.savingKey === key;

                        return Card(h, { class: "gap-3 p-4" })
                          .key(key)
                          .children(
                            h.div
                              .class("flex flex-wrap items-center gap-2")
                              .children(
                                Badge(h, { variant: "outline" }).children(
                                  formatSourceLabel(item.source),
                                ),
                                Badge(h, { variant: "secondary" }).children(
                                  item.status,
                                ),
                                Badge(h, {
                                  variant: sentimentBadgeVariant(
                                    item.sentiment,
                                  ),
                                }).children(item.sentiment),
                                item.category
                                  ? Badge(h, { variant: "outline" }).children(
                                      item.category,
                                    )
                                  : undefined,
                                h.span
                                  .class(
                                    "ml-auto text-xs text-muted-foreground",
                                  )
                                  .children(
                                    new Date(item.createdAt).toLocaleDateString(),
                                  ),
                              ),
                            h.div.class("space-y-1").children(
                              h.p
                                .class("text-sm font-medium")
                                .children(item.summary),
                              item.details
                                ? h.p
                                    .class(
                                      "whitespace-pre-wrap text-sm text-muted-foreground",
                                    )
                                    .children(item.details)
                                : undefined,
                              h.p
                                .class("text-xs text-muted-foreground")
                                .children(
                                  [
                                    item.actorName,
                                    item.actorEmail,
                                    `role: ${item.actorRole}`,
                                  ]
                                    .filter(Boolean)
                                    .join(" | "),
                                ),
                            ),
                            h.div
                              .class(
                                "grid gap-2 border-t border-border pt-3 sm:grid-cols-[140px_1fr_1fr_auto]",
                              )
                              .children(
                                NativeSelect(h, {
                                  size: "sm",
                                  value: draftStatus,
                                  disabled: saving,
                                  onChange: ({ value }) =>
                                    AdminFeedbackMessage.EditedTriageStatus({
                                      key,
                                      status: parseTriageStatus(value),
                                      fallbackNote: item.triageNote ?? "",
                                      fallbackLinear:
                                        item.linearIssueUrl ?? "",
                                    }),
                                })
                                  .attr(
                                    "aria-label",
                                    `Triage status for ${item.id}`,
                                  )
                                  .children(
                                    NativeSelectOption(h)
                                      .attr("value", "new")
                                      .children("new"),
                                    NativeSelectOption(h)
                                      .attr("value", "reviewed")
                                      .children("reviewed"),
                                    NativeSelectOption(h)
                                      .attr("value", "resolved")
                                      .children("resolved"),
                                    NativeSelectOption(h)
                                      .attr("value", "ignored")
                                      .children("ignored"),
                                  ),
                                Input(h, {
                                  props: {
                                    value: draftNote,
                                    disabled: saving,
                                  },
                                  onUpdate: ({ value }) =>
                                    AdminFeedbackMessage.EditedTriageNote({
                                      key,
                                      value,
                                      fallbackStatus: item.status,
                                      fallbackLinear:
                                        item.linearIssueUrl ?? "",
                                    }),
                                }).attrs({
                                  "aria-label": `Triage note for ${item.id}`,
                                  placeholder: "Triage note...",
                                }),
                                Input(h, {
                                  props: {
                                    value: draftLinear,
                                    disabled: saving,
                                  },
                                  onUpdate: ({ value }) =>
                                    AdminFeedbackMessage.EditedLinearUrl({
                                      key,
                                      value,
                                      fallbackStatus: item.status,
                                      fallbackNote: item.triageNote ?? "",
                                    }),
                                }).attrs({
                                  "aria-label": `Linear issue URL for ${item.id}`,
                                  placeholder: "https://linear.app/...",
                                }),
                                Button(h, {
                                  size: "sm",
                                  props: { disabled: saving },
                                  onPress:
                                    AdminFeedbackMessage.SubmittedTriage({
                                      source: item.source,
                                      id: item.id,
                                      status: draftStatus,
                                      triageNote: draftNote,
                                      linearIssueUrl: draftLinear,
                                    }),
                                })
                                  .attr(
                                    "aria-label",
                                    `Save triage for ${item.id}`,
                                  )
                                  .children(
                                    saving ? "Saving..." : "Save triage",
                                  ),
                              ),
                          );
                      }),
                    ),
                })
              : undefined,
            h.queries.items?._tag === "Success"
              ? PaginationBar(h, {
                  onPrevious:
                    model.cursors.length === 0
                      ? undefined
                      : AdminFeedbackMessage.OpenedPreviousPage(),
                  onNext:
                    h.queries.items.value.nextCursor === null
                      ? undefined
                      : AdminFeedbackMessage.OpenedNextPage({
                          cursor: h.queries.items.value.nextCursor,
                        }),
                })
              : undefined,
          ),
        ),
      ),
    ),
});
