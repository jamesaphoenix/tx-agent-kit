import { user } from "@domains/auth";
import { attempt, type DatabaseClient } from "@tx-agent-kit/runtime";
import { and, eq, gte, sql, type AnyColumn } from "drizzle-orm";
import { Effect } from "effect";
import type {
  FeedbackResponseRate,
  FeedbackSentiment,
  FeedbackSinceWindow,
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

/** Loads every feedback source and maps the rows onto one item shape, newest first. */
export const makeUnifiedFeedbackLoader = (db: DatabaseClient) => {
  const profile = { email: user.email, name: user.name };
  const voteCount = sql<number>`(select count(*) from feedback_votes where request_id = feedback_requests.id)`.mapWith(
    Number,
  );

  const loadUnifiedData = (
    app: string,
    since: FeedbackSinceWindow,
    redactPii: boolean,
    /** Leaves out every other item. */
    itemId?: string,
  ) =>
    Effect.gen(function* () {
      const from = sinceThresholdMs(since) ?? 0;
      const isItem = (id: AnyColumn) =>
        itemId === undefined ? undefined : eq(id, itemId);
      const wanted = (time: AnyColumn, id: AnyColumn) =>
        and(gte(time, from), isItem(id));

      const [
        triageRows,
        requestRows,
        reportRows,
        emailRows,
        cancellationRows,
        ratingRows,
      ] = yield* Effect.all([
        attempt(() =>
          db
            .select()
            .from(feedbackTriageStates)
            .where(isItem(feedbackTriageStates.itemId)),
        ),
        attempt(() =>
          db
            .select({ row: feedbackRequests, voteCount, profile })
            .from(feedbackRequests)
            .leftJoin(user, eq(user.id, feedbackRequests.userId))
            .where(wanted(feedbackRequests.createdAt, feedbackRequests.id)),
        ),
        attempt(() =>
          db
            .select({ row: feedbackReports, profile })
            .from(feedbackReports)
            .leftJoin(user, eq(user.id, feedbackReports.userId))
            .where(wanted(feedbackReports.createdAt, feedbackReports.id)),
        ),
        attempt(() =>
          db
            .select({ row: feedbackEmailResponses, profile })
            .from(feedbackEmailResponses)
            .leftJoin(user, eq(user.id, feedbackEmailResponses.userId))
            .where(wanted(feedbackEmailResponses.updatedAt, feedbackEmailResponses.id)),
        ),
        attempt(() =>
          db
            .select({ row: feedbackCancellationDetails, profile })
            .from(feedbackCancellationDetails)
            .leftJoin(user, eq(user.id, feedbackCancellationDetails.userId))
            .where(wanted(feedbackCancellationDetails.updatedAt, feedbackCancellationDetails.id)),
        ),
        attempt(() =>
          db
            .select()
            .from(feedbackRatings)
            .where(wanted(feedbackRatings.updatedAt, feedbackRatings.id)),
        ),
      ]);

      const triageMap = new Map(
        triageRows.map((row) => [`${row.source}:${row.itemId}`, row]),
      );

      const applyIdentity = (email: string | null, name: string | null) => ({
        actorEmail: redactPii ? redactFeedbackEmail(email) : email,
        actorName: redactPii ? null : name,
      });

      const items: PrivateFeedbackItem[] = [];

      for (const { row, voteCount, profile } of requestRows) {
        const triage = triageMap.get(`feature_request:${row.id}`);
        items.push({
          id: row.id,
          app,
          source: "feature_request",
          createdAt: new Date(row.createdAt).toISOString(),
          updatedAt: new Date(
            triage?.updatedAt ?? row.createdAt,
          ).toISOString(),
          status:
            triage?.status ?? mapFeatureRequestFallbackStatus(row.status),
          triageNote: triage?.triageNote ?? null,
          linearIssueUrl: triage?.linearIssueUrl ?? null,
          actorRole: "user",
          ...applyIdentity(profile?.email ?? null, profile?.name ?? null),
          rating: null,
          sentiment: "neutral",
          category: row.status,
          summary: row.title,
          details: row.description.trim().length > 0 ? row.description : null,
          context: {
            requestStatus: row.status,
            voteCount,
          },
        });
      }

      for (const { row, profile } of reportRows) {
        const triage = triageMap.get(`support_report:${row.id}`);
        const sentiment: FeedbackSentiment =
          row.category === "bug" ? "negative" : "neutral";
        items.push({
          id: row.id,
          app,
          source: "support_report",
          createdAt: new Date(row.createdAt).toISOString(),
          updatedAt: new Date(
            triage?.updatedAt ?? row.updatedAt,
          ).toISOString(),
          status: triage?.status ?? row.status,
          triageNote: triage?.triageNote ?? null,
          linearIssueUrl: triage?.linearIssueUrl ?? null,
          actorRole: row.userId ? "user" : "guest",
          ...applyIdentity(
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
        });
      }

      for (const { row, profile } of emailRows) {
        const triage = triageMap.get(`email_exit:${row.id}`);
        const sentiment: FeedbackSentiment =
          row.source === "check_in" && row.reason === "going_great"
            ? "positive"
            : "negative";
        items.push({
          id: row.id,
          app,
          source: "email_exit",
          createdAt: new Date(row.createdAt).toISOString(),
          updatedAt: new Date(
            triage?.updatedAt ?? row.updatedAt,
          ).toISOString(),
          status: triage?.status ?? "new",
          triageNote: triage?.triageNote ?? null,
          linearIssueUrl: triage?.linearIssueUrl ?? null,
          actorRole: "user",
          ...applyIdentity(
            row.email ?? profile?.email ?? null,
            profile?.name ?? null,
          ),
          rating: null,
          sentiment,
          category: row.reason,
          summary: `Email feedback (${row.source}): ${row.reason}`,
          details: row.details,
          context: { emailSource: row.source },
        });
      }

      for (const { row, profile } of cancellationRows) {
        if (row.feedback === null && row.comment === null) {
          continue;
        }
        const triage = triageMap.get(`stripe_cancel:${row.id}`);
        items.push({
          id: row.id,
          app,
          source: "stripe_cancel",
          createdAt: new Date(
            row.canceledAt ?? row.createdAt,
          ).toISOString(),
          updatedAt: new Date(
            triage?.updatedAt ?? row.updatedAt,
          ).toISOString(),
          status: triage?.status ?? "new",
          triageNote: triage?.triageNote ?? null,
          linearIssueUrl: triage?.linearIssueUrl ?? null,
          actorRole: "user",
          ...applyIdentity(profile?.email ?? null, profile?.name ?? null),
          rating: null,
          sentiment: "negative",
          category: row.feedback ?? row.reason ?? "cancelled",
          summary: `Stripe cancellation: ${row.feedback ?? row.reason ?? "comment left"}`,
          details: row.comment,
          context: {
            stripeSubscriptionId: row.stripeSubscriptionId,
            organizationId: row.organizationId,
            stripeReason: row.reason,
          },
        });
      }

      const cancellationsAnswered = cancellationRows.filter(
        ({ row }) => row.feedback !== null || row.comment !== null,
      ).length;
      const emailWithDetails = emailRows.filter(
        ({ row }) => row.details !== null && row.details.trim().length > 0,
      ).length;
      const reportsTriaged = reportRows.filter(({ row }) => {
        const triage = triageMap.get(`support_report:${row.id}`);
        const status = triage?.status ?? row.status;
        return status !== "new";
      }).length;
      const ratingsWithContext = ratingRows.filter(
        (row) =>
          (row.reasonTag !== null && row.reasonTag.trim().length > 0) ||
          (row.note !== null && row.note.trim().length > 0),
      ).length;

      const responseRates: FeedbackResponseRate[] = [
        {
          channel: "stripe_cancellation",
          label: "Stripe cancellation survey",
          asked: cancellationRows.length,
          answered: cancellationsAnswered,
          ratePercent: computeRatePercent(
            cancellationRows.length,
            cancellationsAnswered,
          ),
        },
        {
          channel: "email_feedback_details",
          label: "1-click email with details",
          asked: emailRows.length,
          answered: emailWithDetails,
          ratePercent: computeRatePercent(
            emailRows.length,
            emailWithDetails,
          ),
        },
        {
          channel: "support_triage",
          label: "In-app reports triaged",
          asked: reportRows.length,
          answered: reportsTriaged,
          ratePercent: computeRatePercent(
            reportRows.length,
            reportsTriaged,
          ),
        },
        {
          channel: "ratings_with_context",
          label: "Ratings with reason or note",
          asked: ratingRows.length,
          answered: ratingsWithContext,
          ratePercent: computeRatePercent(
            ratingRows.length,
            ratingsWithContext,
          ),
        },
      ];

      return { items, responseRates };
    });

  return loadUnifiedData;
};
