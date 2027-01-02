import { FeedbackSinceWindowSchema } from "@tx-agent-kit/application/api";
import { Schema } from "effect";
import { Command, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { AdminGate } from "@/components/shared/admin-gate";
import {
  PaginationBar,
  QueryView,
  SEARCH_PAUSE,
} from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ToastProvider, toast } from "@/components/ui/sonner";
import { Switch } from "@/components/ui/switch";
import { formatErrorMessage } from "@/lib/errors";
import {
  AdminFeedbackMessage,
  parseSinceWindow,
  renderFeedbackQueueCard,
  renderFeedbackQueueFilters,
  renderFeedbackSummarySection,
  renderRatingsRankingsTable,
  TriageDraftSchema,
  type TriageDraft,
} from "./components/feedback-hub-sections";
import {
  AdminFeedbackItemsQuery,
  AdminFeedbackRankingsQuery,
  AdminFeedbackSummaryQuery,
  UpdateAdminFeedbackTriageCommand,
} from "./queries";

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
      ChangedStatusFilter: ({ value }) =>
        $.evolve({ statusFilter: value, cursors: [] }),
      ChangedSentiment: ({ value }) =>
        $.evolve({ sentiment: value, cursors: [] }),
      UpdatedSearch: ({ value }) => $.evolve({ search: value, cursors: [] }),
      OpenedNextPage: ({ cursor }) =>
        $.evolve({ cursors: [...$.model.cursors, cursor] }),
      OpenedPreviousPage: () =>
        $.evolve({ cursors: $.model.cursors.slice(0, -1) }),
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
            .class(
              "inline-flex items-center gap-2 text-xs text-muted-foreground",
            )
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
              render: (summary) => renderFeedbackSummarySection(h, summary),
            })
          : undefined,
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
                  renderRatingsRankingsTable(h, rankings.items),
              })
            : undefined,
        ),
        SectionCard(
          h,
          {
            title: "Unified feedback queue",
            description:
              "Filter across sources and triage items inline with status, notes, and Linear issue links.",
          },
          h.div.class("space-y-4").children(
            renderFeedbackQueueFilters(h, model),
            h.queries.items !== undefined
              ? QueryView(h, h.queries.items, {
                  isEmpty: (data) => data.items.length === 0,
                  emptyTitle: "No matching feedback items",
                  emptyDescription:
                    "Adjust your filters or time window to see other items.",
                  render: (list) =>
                    h.div.class("space-y-3").children(
                      list.items.map((item) =>
                        renderFeedbackQueueCard(
                          h,
                          item,
                          model.drafts,
                          model.savingKey,
                        ),
                      ),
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
