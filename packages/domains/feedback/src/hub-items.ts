import { user } from "@domains/auth";
import { attempt, type DatabaseClient } from "@tx-agent-kit/runtime";
import { and, eq, gte, sql, type AnyColumn } from "drizzle-orm";
import { Effect } from "effect";
import type {
  FeedbackResponseRate,
  FeedbackSentiment,
  FeedbackSinceWindow,
  FeedbackTriageStatus,
  PrivateFeedbackItem,
} from "./api";
import {
  redactFeedbackEmail,
  sinceThresholdMs,
  computeRatePercent,
  mapFeatureRequestFallbackStatus,
} from "./hub-analytics";
import { feedbackRatings, feedbackReports, feedbackRequests } from "./schema";
import {
  feedbackCancellationDetails,
  feedbackEmailResponses,
  feedbackTriageStates,
} from "./schema.internal";

type TriageRow = typeof feedbackTriageStates.$inferSelect;
type UserProfile = { readonly email: string; readonly name: string } | null;

interface FeedbackMappingContext {
  readonly app: string;
  readonly triageMap: ReadonlyMap<string, TriageRow>;
  readonly redactPii: boolean;
}

const formatIdentity = (
  redactPii: boolean,
  email: string | null,
  name: string | null,
) => ({
  actorEmail: redactPii ? redactFeedbackEmail(email) : email,
  actorName: redactPii ? null : name,
});

const triageFields = (
  triage: TriageRow | undefined,
  fallbackUpdatedAt: number,
  fallbackStatus: FeedbackTriageStatus,
) => ({
  updatedAt: new Date(triage?.updatedAt ?? fallbackUpdatedAt).toISOString(),
  status: triage?.status ?? fallbackStatus,
  triageNote: triage?.triageNote ?? null,
  linearIssueUrl: triage?.linearIssueUrl ?? null,
});

const hasText = (value: string | null): boolean =>
  value !== null && value.trim().length > 0;

const mapFeatureRequestItem = (
  ctx: FeedbackMappingContext,
  entry: {
    readonly row: typeof feedbackRequests.$inferSelect;
    readonly voteCount: number;
    readonly profile: UserProfile;
  },
): PrivateFeedbackItem => {
  const { row, voteCount, profile } = entry;
  const triage = ctx.triageMap.get(`feature_request:${row.id}`);
  return {
    id: row.id,
    app: ctx.app,
    source: "feature_request",
    createdAt: new Date(row.createdAt).toISOString(),
    ...triageFields(
      triage,
      row.createdAt,
      mapFeatureRequestFallbackStatus(row.status),
    ),
    actorRole: "user",
    ...formatIdentity(ctx.redactPii, profile?.email ?? null, profile?.name ?? null),
    rating: null,
    sentiment: "neutral",
    category: row.status,
    summary: row.title,
    details: row.description.trim().length > 0 ? row.description : null,
    context: {
      requestStatus: row.status,
      voteCount,
    },
  };
};

const mapSupportReportItem = (
  ctx: FeedbackMappingContext,
  entry: {
    readonly row: typeof feedbackReports.$inferSelect;
    readonly profile: UserProfile;
  },
): PrivateFeedbackItem => {
  const { row, profile } = entry;
  const triage = ctx.triageMap.get(`support_report:${row.id}`);
  const sentiment: FeedbackSentiment =
    row.category === "bug" ? "negative" : "neutral";
  return {
    id: row.id,
    app: ctx.app,
    source: "support_report",
    createdAt: new Date(row.createdAt).toISOString(),
    ...triageFields(triage, row.updatedAt, row.status),
    actorRole: row.userId ? "user" : "guest",
    ...formatIdentity(
      ctx.redactPii,
      row.actorEmail ?? profile?.email ?? null,
      row.actorName ?? profile?.name ?? null,
    ),
    rating: null,
    sentiment,
    category: row.category,
    summary: `[${row.category}] ${row.message.slice(0, 120)}`,
    details: row.message,
    context: {
      route: row.route,
      viewport: row.viewport,
      posthogReplayUrl: row.posthogReplayUrl,
    },
  };
};

const mapEmailResponseItem = (
  ctx: FeedbackMappingContext,
  entry: {
    readonly row: typeof feedbackEmailResponses.$inferSelect;
    readonly profile: UserProfile;
  },
): PrivateFeedbackItem => {
  const { row, profile } = entry;
  const triage = ctx.triageMap.get(`email_exit:${row.id}`);
  const sentiment: FeedbackSentiment =
    row.source === "check_in" && row.reason === "going_great"
      ? "positive"
      : "negative";
  return {
    id: row.id,
    app: ctx.app,
    source: "email_exit",
    createdAt: new Date(row.createdAt).toISOString(),
    ...triageFields(triage, row.updatedAt, "new"),
    actorRole: "user",
    ...formatIdentity(
      ctx.redactPii,
      row.email ?? profile?.email ?? null,
      profile?.name ?? null,
    ),
    rating: null,
    sentiment,
    category: row.reason,
    summary: `Email feedback (${row.source}): ${row.reason}`,
    details: row.details,
    context: { emailSource: row.source },
  };
};

const mapCancellationItem = (
  ctx: FeedbackMappingContext,
  entry: {
    readonly row: typeof feedbackCancellationDetails.$inferSelect;
    readonly profile: UserProfile;
  },
): PrivateFeedbackItem | null => {
  const { row, profile } = entry;
  if (row.feedback === null && row.comment === null) return null;
  const triage = ctx.triageMap.get(`stripe_cancel:${row.id}`);
  const reasonLabel = row.feedback ?? row.reason;
  return {
    id: row.id,
    app: ctx.app,
    source: "stripe_cancel",
    createdAt: new Date(row.canceledAt ?? row.createdAt).toISOString(),
    ...triageFields(triage, row.updatedAt, "new"),
    actorRole: "user",
    ...formatIdentity(ctx.redactPii, profile?.email ?? null, profile?.name ?? null),
    rating: null,
    sentiment: "negative",
    category: reasonLabel ?? "cancelled",
    summary: `Stripe cancellation: ${reasonLabel ?? "comment left"}`,
    details: row.comment,
    context: {
      stripeSubscriptionId: row.stripeSubscriptionId,
      organizationId: row.organizationId,
      stripeReason: row.reason,
    },
  };
};

const makeResponseRate = (
  channel: FeedbackResponseRate["channel"],
  label: string,
  asked: number,
  answered: number,
): FeedbackResponseRate => ({
  channel,
  label,
  asked,
  answered,
  ratePercent: computeRatePercent(asked, answered),
});

const buildFeedbackResponseRates = (input: {
  readonly cancellationRows: ReadonlyArray<{
    readonly row: typeof feedbackCancellationDetails.$inferSelect;
  }>;
  readonly emailRows: ReadonlyArray<{
    readonly row: typeof feedbackEmailResponses.$inferSelect;
  }>;
  readonly reportRows: ReadonlyArray<{
    readonly row: typeof feedbackReports.$inferSelect;
  }>;
  readonly ratingRows: ReadonlyArray<typeof feedbackRatings.$inferSelect>;
  readonly triageMap: ReadonlyMap<string, TriageRow>;
}): FeedbackResponseRate[] => {
  const cancellationsAnswered = input.cancellationRows.filter(
    ({ row }) => row.feedback !== null || row.comment !== null,
  ).length;
  const emailWithDetails = input.emailRows.filter(({ row }) =>
    hasText(row.details),
  ).length;
  const reportsTriaged = input.reportRows.filter(({ row }) => {
    const status =
      input.triageMap.get(`support_report:${row.id}`)?.status ?? row.status;
    return status !== "new";
  }).length;
  const ratingsWithContext = input.ratingRows.filter(
    (row) => hasText(row.reasonTag) || hasText(row.note),
  ).length;

  return [
    makeResponseRate(
      "stripe_cancellation",
      "Stripe cancellation survey",
      input.cancellationRows.length,
      cancellationsAnswered,
    ),
    makeResponseRate(
      "email_feedback_details",
      "1-click email with details",
      input.emailRows.length,
      emailWithDetails,
    ),
    makeResponseRate(
      "support_triage",
      "In-app reports triaged",
      input.reportRows.length,
      reportsTriaged,
    ),
    makeResponseRate(
      "ratings_with_context",
      "Ratings with reason or note",
      input.ratingRows.length,
      ratingsWithContext,
    ),
  ];
};

const queryUnifiedFeedbackSources = (
  db: DatabaseClient,
  from: number,
  itemId?: string,
) => {
  const profile = { email: user.email, name: user.name };
  const voteCount =
    sql<number>`(select count(*) from feedback_votes where request_id = feedback_requests.id)`.mapWith(
      Number,
    );
  const isItem = (id: AnyColumn) =>
    itemId === undefined ? undefined : eq(id, itemId);
  const wanted = (time: AnyColumn, id: AnyColumn) =>
    and(gte(time, from), isItem(id));

  return Effect.all({
    triageRows: attempt(() =>
      db
        .select()
        .from(feedbackTriageStates)
        .where(isItem(feedbackTriageStates.itemId)),
    ),
    requestRows: attempt(() =>
      db
        .select({ row: feedbackRequests, voteCount, profile })
        .from(feedbackRequests)
        .leftJoin(user, eq(user.id, feedbackRequests.userId))
        .where(wanted(feedbackRequests.createdAt, feedbackRequests.id)),
    ),
    reportRows: attempt(() =>
      db
        .select({ row: feedbackReports, profile })
        .from(feedbackReports)
        .leftJoin(user, eq(user.id, feedbackReports.userId))
        .where(wanted(feedbackReports.createdAt, feedbackReports.id)),
    ),
    emailRows: attempt(() =>
      db
        .select({ row: feedbackEmailResponses, profile })
        .from(feedbackEmailResponses)
        .leftJoin(user, eq(user.id, feedbackEmailResponses.userId))
        .where(wanted(feedbackEmailResponses.updatedAt, feedbackEmailResponses.id)),
    ),
    cancellationRows: attempt(() =>
      db
        .select({ row: feedbackCancellationDetails, profile })
        .from(feedbackCancellationDetails)
        .leftJoin(user, eq(user.id, feedbackCancellationDetails.userId))
        .where(
          wanted(
            feedbackCancellationDetails.updatedAt,
            feedbackCancellationDetails.id,
          ),
        ),
    ),
    ratingRows: attempt(() =>
      db
        .select()
        .from(feedbackRatings)
        .where(wanted(feedbackRatings.updatedAt, feedbackRatings.id)),
    ),
  });
};

/** Loads every feedback source and maps the rows onto one item shape, newest first. */
export const makeUnifiedFeedbackLoader = (db: DatabaseClient) => {
  const loadUnifiedData = (
    app: string,
    since: FeedbackSinceWindow,
    redactPii: boolean,
    /** Leaves out every other item. */
    itemId?: string,
  ) =>
    Effect.gen(function* () {
      const from = sinceThresholdMs(since) ?? 0;
      const sources = yield* queryUnifiedFeedbackSources(db, from, itemId);
      const triageMap = new Map(
        sources.triageRows.map((row) => [`${row.source}:${row.itemId}`, row]),
      );
      const ctx: FeedbackMappingContext = { app, triageMap, redactPii };

      const items: PrivateFeedbackItem[] = [
        ...sources.requestRows.map((entry) => mapFeatureRequestItem(ctx, entry)),
        ...sources.reportRows.map((entry) => mapSupportReportItem(ctx, entry)),
        ...sources.emailRows.map((entry) => mapEmailResponseItem(ctx, entry)),
        ...sources.cancellationRows.flatMap((entry) => {
          const mapped = mapCancellationItem(ctx, entry);
          return mapped ? [mapped] : [];
        }),
      ];

      const responseRates = buildFeedbackResponseRates({
        cancellationRows: sources.cancellationRows,
        emailRows: sources.emailRows,
        reportRows: sources.reportRows,
        ratingRows: sources.ratingRows,
        triageMap,
      });

      return { items, responseRates };
    });

  return loadUnifiedData;
};
