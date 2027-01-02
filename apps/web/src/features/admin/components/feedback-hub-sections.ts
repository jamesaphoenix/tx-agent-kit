import {
  FeedbackHubSourceSchema,
  FeedbackSinceWindowSchema,
  FeedbackTriageStatusSchema,
} from "@tx-agent-kit/application/api";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export const TriageDraftSchema = Schema.Struct({
  status: FeedbackTriageStatusSchema,
  triageNote: Schema.String,
  linearIssueUrl: Schema.String,
});
export type TriageDraft = typeof TriageDraftSchema.Type;

export const AdminFeedbackMessage = UiSchema.TaggedEnum({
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

export type AdminFeedbackMessage = typeof AdminFeedbackMessage.Type;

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

export function parseSinceWindow(
  raw: string | undefined,
): typeof FeedbackSinceWindowSchema.Type {
  if (raw === "7d" || raw === "30d" || raw === "90d" || raw === "all") {
    return raw;
  }
  return "30d";
}

export function parseTriageStatus(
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

export interface FeedbackSummaryData {
  readonly totals: {
    readonly totalItems: number;
    readonly untriagedCount: number;
    readonly bySentiment: {
      readonly negative: number;
      readonly positive: number;
    };
  };
  readonly responseRates: ReadonlyArray<{
    readonly channel: string;
    readonly label: string;
    readonly answered: number;
    readonly asked: number;
    readonly ratePercent: number;
  }>;
}

export function renderFeedbackSummarySection(
  h: Html.H<AdminFeedbackMessage>,
  summary: FeedbackSummaryData,
) {
  return h.div.class("space-y-6").children(
    h.div.class("grid gap-4 sm:grid-cols-2 lg:grid-cols-4").children(
      Card(h, { class: "gap-1 p-4" }).children(
        h.p.class("text-xs text-muted-foreground").children("Total items"),
        h.p
          .class("text-2xl font-semibold tabular-nums")
          .children(String(summary.totals.totalItems)),
      ),
      Card(h, { class: "gap-1 p-4" }).children(
        h.p.class("text-xs text-muted-foreground").children("Untriaged (new)"),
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
                    TableCell(h, { class: "font-medium" }).children(rate.label),
                    TableCell(h, { class: "tabular-nums" }).children(
                      String(rate.answered),
                    ),
                    TableCell(h, { class: "tabular-nums" }).children(
                      String(rate.asked),
                    ),
                    TableCell(h, {
                      class: "font-medium tabular-nums",
                    }).children(`${rate.ratePercent}%`),
                  ),
              ),
            ),
          ),
    ),
  );
}

export interface FeedbackRankingRow {
  readonly key: string;
  readonly label: string;
  readonly votes: number;
  readonly averageRating: number;
  readonly positiveRatePercent: number;
  readonly recentVotes7d: number;
  readonly reasonTags: Readonly<Record<string, number>>;
}

export function renderRatingsRankingsTable(
  h: Html.H<AdminFeedbackMessage>,
  items: ReadonlyArray<FeedbackRankingRow>,
) {
  return Table(h).children(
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
      items.map((item) => {
        const tags = Object.entries(item.reasonTags)
          .sort((a, b) => b[1] - a[1])
          .map(([tag, count]) => `${tag} (${count})`)
          .join(", ");
        return TableRow(h)
          .key(item.key)
          .children(
            TableCell(h, { class: "font-medium" }).children(item.label),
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
            TableCell(h, { class: "text-xs text-muted-foreground" }).children(
              tags || "None",
            ),
          );
      }),
    ),
  );
}

export function renderFeedbackQueueFilters(
  h: Html.H<AdminFeedbackMessage>,
  filters: {
    readonly source: string;
    readonly statusFilter: string;
    readonly sentiment: string;
    readonly search: string;
  },
) {
  return h.div.class("grid gap-3 sm:grid-cols-2 lg:grid-cols-4").children(
    NativeSelect(h, {
      size: "sm",
      value: filters.source,
      onChange: ({ value }) => AdminFeedbackMessage.ChangedSource({ value }),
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
      value: filters.statusFilter,
      onChange: ({ value }) =>
        AdminFeedbackMessage.ChangedStatusFilter({ value }),
    })
      .attr("aria-label", "Filter by status")
      .children(
        NativeSelectOption(h).attr("value", "").children("All statuses"),
        NativeSelectOption(h).attr("value", "new").children("New"),
        NativeSelectOption(h).attr("value", "reviewed").children("Reviewed"),
        NativeSelectOption(h).attr("value", "resolved").children("Resolved"),
        NativeSelectOption(h).attr("value", "ignored").children("Ignored"),
      ),
    NativeSelect(h, {
      size: "sm",
      value: filters.sentiment,
      onChange: ({ value }) => AdminFeedbackMessage.ChangedSentiment({ value }),
    })
      .attr("aria-label", "Filter by sentiment")
      .children(
        NativeSelectOption(h).attr("value", "").children("All sentiments"),
        NativeSelectOption(h).attr("value", "negative").children("Negative"),
        NativeSelectOption(h).attr("value", "neutral").children("Neutral"),
        NativeSelectOption(h).attr("value", "positive").children("Positive"),
      ),
    Input(h, {
      props: { value: filters.search },
      onUpdate: ({ value }) => AdminFeedbackMessage.UpdatedSearch({ value }),
    }).attrs({
      "aria-label": "Search feedback items",
      placeholder: "Search summary, email, category...",
    }),
  );
}

export interface FeedbackQueueItem {
  readonly id: string;
  readonly source: typeof FeedbackHubSourceSchema.Type;
  readonly status: typeof FeedbackTriageStatusSchema.Type;
  readonly sentiment: "positive" | "neutral" | "negative";
  readonly category: string | null;
  readonly summary: string;
  readonly details: string | null;
  readonly actorName: string | null;
  readonly actorEmail: string | null;
  readonly actorRole: string;
  readonly triageNote: string | null;
  readonly linearIssueUrl: string | null;
  readonly createdAt: string | number;
}

function renderTriageControls(
  h: Html.H<AdminFeedbackMessage>,
  item: FeedbackQueueItem,
  state: {
    readonly key: string;
    readonly draftStatus: typeof FeedbackTriageStatusSchema.Type;
    readonly draftNote: string;
    readonly draftLinear: string;
    readonly saving: boolean;
  },
) {
  return h.div
    .class(
      "grid gap-2 border-t border-border pt-3 sm:grid-cols-[140px_1fr_1fr_auto]",
    )
    .children(
      NativeSelect(h, {
        size: "sm",
        value: state.draftStatus,
        disabled: state.saving,
        onChange: ({ value }) =>
          AdminFeedbackMessage.EditedTriageStatus({
            key: state.key,
            status: parseTriageStatus(value),
            fallbackNote: item.triageNote ?? "",
            fallbackLinear: item.linearIssueUrl ?? "",
          }),
      })
        .attr("aria-label", `Triage status for ${item.id}`)
        .children(
          NativeSelectOption(h).attr("value", "new").children("new"),
          NativeSelectOption(h).attr("value", "reviewed").children("reviewed"),
          NativeSelectOption(h).attr("value", "resolved").children("resolved"),
          NativeSelectOption(h).attr("value", "ignored").children("ignored"),
        ),
      Input(h, {
        props: { value: state.draftNote, disabled: state.saving },
        onUpdate: ({ value }) =>
          AdminFeedbackMessage.EditedTriageNote({
            key: state.key,
            value,
            fallbackStatus: item.status,
            fallbackLinear: item.linearIssueUrl ?? "",
          }),
      }).attrs({
        "aria-label": `Triage note for ${item.id}`,
        placeholder: "Triage note...",
      }),
      Input(h, {
        props: { value: state.draftLinear, disabled: state.saving },
        onUpdate: ({ value }) =>
          AdminFeedbackMessage.EditedLinearUrl({
            key: state.key,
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
        props: { disabled: state.saving },
        onPress: AdminFeedbackMessage.SubmittedTriage({
          source: item.source,
          id: item.id,
          status: state.draftStatus,
          triageNote: state.draftNote,
          linearIssueUrl: state.draftLinear,
        }),
      })
        .attr("aria-label", `Save triage for ${item.id}`)
        .children(state.saving ? "Saving..." : "Save triage"),
    );
}

export function renderFeedbackQueueCard(
  h: Html.H<AdminFeedbackMessage>,
  item: FeedbackQueueItem,
  drafts: Readonly<Record<string, TriageDraft>>,
  savingKey: string | null,
) {
  const key = `${item.source}:${item.id}`;
  const draft = drafts[key];
  const draftStatus = draft?.status ?? item.status;
  const draftNote = draft?.triageNote ?? item.triageNote ?? "";
  const draftLinear = draft?.linearIssueUrl ?? item.linearIssueUrl ?? "";
  const saving = savingKey === key;

  return Card(h, { class: "gap-3 p-4" })
    .key(key)
    .children(
      h.div.class("flex flex-wrap items-center gap-2").children(
        Badge(h, { variant: "outline" }).children(
          formatSourceLabel(item.source),
        ),
        Badge(h, { variant: "secondary" }).children(item.status),
        Badge(h, { variant: sentimentBadgeVariant(item.sentiment) }).children(
          item.sentiment,
        ),
        item.category
          ? Badge(h, { variant: "outline" }).children(item.category)
          : undefined,
        h.span
          .class("ml-auto text-xs text-muted-foreground")
          .children(new Date(item.createdAt).toLocaleDateString()),
      ),
      h.div.class("space-y-1").children(
        h.p.class("text-sm font-medium").children(item.summary),
        item.details
          ? h.p
              .class("whitespace-pre-wrap text-sm text-muted-foreground")
              .children(item.details)
          : undefined,
        h.p
          .class("text-xs text-muted-foreground")
          .children(
            [item.actorName, item.actorEmail, `role: ${item.actorRole}`]
              .filter(Boolean)
              .join(" | "),
          ),
      ),
      renderTriageControls(h, item, {
        key,
        draftStatus,
        draftNote,
        draftLinear,
        saving,
      }),
    );
}
