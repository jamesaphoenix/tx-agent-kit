import { user } from "@tx-agent-kit/auth";
import {
  ControlDatabase,
  attempt,
  failure,
  required,
  type DomainError,
} from "@tx-agent-kit/runtime";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { Context, Effect, Layer, Option, Schema } from "effect";
import {
  EMAIL_FEEDBACK_REASON_OPTIONS,
  FEEDBACK_HUB_SOURCES,
  FeedbackHubSourceSchema,
  type EmailFeedbackSessionResponse,
  type EmailFeedbackSource,
  type FeedbackHubSource,
  type FeedbackRatingRankingItem,
  type FeedbackRatingRecord,
  type FeedbackReportRecord,
  type FeedbackResponseRate,
  type FeedbackSentiment,
  type FeedbackSinceWindow,
  type FeedbackTriageStatus,
  type FeedbackTriageUpdateRequest,
  type FeedbackTriageUpdateResponse,
  type PrivateFeedbackItem,
  type PrivateFeedbackItemsResponse,
  type PrivateFeedbackRankingsResponse,
  type PrivateFeedbackSummaryResponse,
  type SubmitEmailFeedbackResponse,
  type SubmitFeedbackReportPayload,
  type UpsertFeedbackRatingPayload,
} from "./api";
import {
  feedbackRatings,
  feedbackReports,
  feedbackRequests,
} from "./schema";
import {
  feedbackCancellationDetails,
  feedbackEmailResponses,
  feedbackTriageStates,
} from "./schema.internal";

type CheckDtoParity<Dto, Row extends Dto> = [
  keyof Row extends keyof Dto ? true : never,
  keyof Dto extends keyof Row ? true : never,
];
const _hubDtoParity: [
  CheckDtoParity<FeedbackReportRecord, typeof feedbackReports.$inferSelect>,
  CheckDtoParity<FeedbackRatingRecord, typeof feedbackRatings.$inferSelect>,
] = [
  [true, true],
  [true, true],
];
void _hubDtoParity;

const DAY_MS = 86_400_000;

export function redactFeedbackEmail(email: string | null): string | null {
  if (!email) return null;
  const atIndex = email.indexOf("@");
  if (atIndex <= 0) return "[redacted]";
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  return `${local.charAt(0)}***@${domain}`;
}

export function sinceThresholdMs(
  since: FeedbackSinceWindow,
  nowMs = Date.now(),
): number | null {
  switch (since) {
    case "7d":
      return nowMs - 7 * DAY_MS;
    case "30d":
      return nowMs - 30 * DAY_MS;
    case "90d":
      return nowMs - 90 * DAY_MS;
    case "all":
      return null;
  }
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function computeRatePercent(asked: number, answered: number): number {
  return asked > 0 ? round1((answered / asked) * 100) : 0;
}

const FeedbackCursorSchema = Schema.Struct({
  createdAt: Schema.String,
  source: FeedbackHubSourceSchema,
  id: Schema.String,
});

const decodeFeedbackCursorJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(FeedbackCursorSchema),
);

export function encodeFeedbackCursor(
  createdAt: string,
  source: FeedbackHubSource,
  id: string,
): string {
  return Buffer.from(JSON.stringify({ createdAt, source, id }), "utf8").toString(
    "base64url",
  );
}

export function decodeFeedbackCursor(
  raw: string | undefined,
): {
  readonly createdAt: string;
  readonly source: FeedbackHubSource;
  readonly id: string;
} | null {
  if (!raw) return null;
  const text = Buffer.from(raw, "base64url").toString("utf8");
  const decoded = decodeFeedbackCursorJson(text);
  return Option.isSome(decoded) ? decoded.value : null;
}

function compareItemsNewestFirst(
  a: PrivateFeedbackItem,
  b: PrivateFeedbackItem,
): number {
  const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
  if (diff !== 0) return diff;
  return `${b.source}:${b.id}`.localeCompare(`${a.source}:${a.id}`);
}

export interface FeedbackRatingRowInput {
  readonly surface: string;
  readonly targetKey: string;
  readonly rating: number;
  readonly reasonTag: string | null;
  readonly updatedAt: number;
}

/** Pure rankings aggregation from `feedback_ratings` rows. */
export function computeFeedbackRankings(
  rows: ReadonlyArray<FeedbackRatingRowInput>,
  options: {
    readonly app: string;
    readonly since: FeedbackSinceWindow;
    readonly nowMs?: number | undefined;
  },
): PrivateFeedbackRankingsResponse {
  const nowMs = options.nowMs ?? Date.now();
  const threshold = sinceThresholdMs(options.since, nowMs);
  const sevenDaysAgo = nowMs - 7 * DAY_MS;

  const filtered =
    threshold === null
      ? rows
      : rows.filter((row) => row.updatedAt >= threshold);

  interface Bucket {
    readonly key: string;
    readonly label: string;
    votes: number;
    sum: number;
    positive: number;
    readonly distribution: {
      "1": number;
      "2": number;
      "3": number;
      "4": number;
      "5": number;
    };
    readonly reasonTags: Record<string, number>;
    recentVotes7d: number;
    recentSum7d: number;
  }

  const buckets = new Map<string, Bucket>();

  for (const row of filtered) {
    const key = `${row.surface}:${row.targetKey}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        key,
        label: `${row.surface} / ${row.targetKey}`,
        votes: 0,
        sum: 0,
        positive: 0,
        distribution: { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 },
        reasonTags: {},
        recentVotes7d: 0,
        recentSum7d: 0,
      };
      buckets.set(key, bucket);
    }

    bucket.votes += 1;
    bucket.sum += row.rating;
    if (row.rating >= 4) bucket.positive += 1;

    if (row.rating === 1) bucket.distribution["1"] += 1;
    else if (row.rating === 2) bucket.distribution["2"] += 1;
    else if (row.rating === 3) bucket.distribution["3"] += 1;
    else if (row.rating === 4) bucket.distribution["4"] += 1;
    else if (row.rating === 5) bucket.distribution["5"] += 1;

    const tag = row.reasonTag?.trim();
    if (tag) {
      bucket.reasonTags[tag] = (bucket.reasonTags[tag] ?? 0) + 1;
    }

    if (row.updatedAt >= sevenDaysAgo) {
      bucket.recentVotes7d += 1;
      bucket.recentSum7d += row.rating;
    }
  }

  const items: FeedbackRatingRankingItem[] = [...buckets.values()]
    .map((bucket) => ({
      key: bucket.key,
      label: bucket.label,
      votes: bucket.votes,
      averageRating: round2(bucket.sum / bucket.votes),
      positiveRatePercent: round1((bucket.positive / bucket.votes) * 100),
      distribution: bucket.distribution,
      reasonTags: bucket.reasonTags,
      recentVotes7d: bucket.recentVotes7d,
      recentAverage7d:
        bucket.recentVotes7d > 0
          ? round2(bucket.recentSum7d / bucket.recentVotes7d)
          : null,
    }))
    .sort((a, b) => {
      if (b.votes !== a.votes) return b.votes - a.votes;
      if (b.averageRating !== a.averageRating)
        return b.averageRating - a.averageRating;
      return a.key.localeCompare(b.key);
    });

  return {
    app: options.app,
    kind: "ratings",
    since: options.since,
    totalVotes: filtered.length,
    items,
  };
}

/** Pure summary builder over normalized unified items and response-rate rows. */
export function buildFeedbackSummary(input: {
  readonly app: string;
  readonly since: FeedbackSinceWindow;
  readonly items: ReadonlyArray<PrivateFeedbackItem>;
  readonly responseRates: ReadonlyArray<FeedbackResponseRate>;
  readonly generatedAt?: string | undefined;
}): PrivateFeedbackSummaryResponse {
  const sorted = [...input.items].sort(compareItemsNewestFirst);
  const byStatus = { new: 0, reviewed: 0, resolved: 0, ignored: 0 };
  const bySentiment = { positive: 0, neutral: 0, negative: 0 };
  const sourceStats = new Map<
    FeedbackHubSource,
    { count: number; untriagedCount: number }
  >();
  for (const source of FEEDBACK_HUB_SOURCES) {
    sourceStats.set(source, { count: 0, untriagedCount: 0 });
  }
  const reasonCounts = new Map<
    string,
    { source: FeedbackHubSource; category: string; count: number }
  >();

  for (const item of sorted) {
    byStatus[item.status] += 1;
    bySentiment[item.sentiment] += 1;
    const stat = sourceStats.get(item.source);
    if (stat) {
      stat.count += 1;
      if (item.status === "new") stat.untriagedCount += 1;
    }
    if (item.category) {
      const key = `${item.source}:${item.category}`;
      const existing = reasonCounts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        reasonCounts.set(key, {
          source: item.source,
          category: item.category,
          count: 1,
        });
      }
    }
  }

  const topReasons = [...reasonCounts.values()]
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category))
    .slice(0, 12);

  const latestNegative = sorted
    .filter((item) => item.sentiment === "negative")
    .slice(0, 5);

  return {
    app: input.app,
    since: input.since,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    totals: {
      totalItems: sorted.length,
      untriagedCount: byStatus.new,
      byStatus,
      bySentiment,
      bySource: FEEDBACK_HUB_SOURCES.map((source) => ({
        source,
        count: sourceStats.get(source)?.count ?? 0,
        untriagedCount: sourceStats.get(source)?.untriagedCount ?? 0,
      })),
    },
    responseRates: [...input.responseRates],
    topReasons,
    highlights: { latestNegative },
  };
}

/** Pure filter and cursor pagination over normalized unified items. */
export function filterAndPaginateFeedbackItems(
  items: ReadonlyArray<PrivateFeedbackItem>,
  options: {
    readonly app: string;
    readonly source?: FeedbackHubSource | undefined;
    readonly status?: FeedbackTriageStatus | undefined;
    readonly sentiment?: FeedbackSentiment | undefined;
    readonly q?: string | undefined;
    readonly limit?: number | undefined;
    readonly cursor?: string | undefined;
  },
): PrivateFeedbackItemsResponse {
  const sorted = [...items].sort(compareItemsNewestFirst);
  const query = options.q?.trim().toLowerCase() ?? "";

  const filtered = sorted.filter((item) => {
    if (options.source && item.source !== options.source) return false;
    if (options.status && item.status !== options.status) return false;
    if (options.sentiment && item.sentiment !== options.sentiment) return false;
    if (query.length > 0) {
      const hay =
        `${item.summary} ${item.details ?? ""} ${item.category ?? ""} ${item.actorEmail ?? ""} ${item.actorName ?? ""}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const totalMatching = filtered.length;
  const parsedCursor = decodeFeedbackCursor(options.cursor);
  const afterCursor = parsedCursor
    ? filtered.filter((item) => {
        const cmpTime =
          Date.parse(item.createdAt) - Date.parse(parsedCursor.createdAt);
        if (cmpTime < 0) return true;
        if (cmpTime > 0) return false;
        return (
          `${item.source}:${item.id}`.localeCompare(
            `${parsedCursor.source}:${parsedCursor.id}`,
          ) < 0
        );
      })
    : filtered;

  const pageLimit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const page = afterCursor.slice(0, pageLimit);
  const last = page.at(-1);
  const nextCursor =
    afterCursor.length > pageLimit && last
      ? encodeFeedbackCursor(last.createdAt, last.source, last.id)
      : null;

  return {
    app: options.app,
    items: page,
    nextCursor,
    totalMatching,
  };
}

function mapFeatureRequestFallbackStatus(
  status: typeof feedbackRequests.$inferSelect.status,
): FeedbackTriageStatus {
  switch (status) {
    case "done":
      return "resolved";
    case "declined":
      return "ignored";
    case "planned":
    case "in_progress":
      return "reviewed";
    default:
      return "new";
  }
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export interface RecordCancellationFeedbackInput {
  readonly stripeSubscriptionId: string;
  readonly organizationId: string;
  readonly userId?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly feedback?: string | null | undefined;
  readonly comment?: string | null | undefined;
  readonly canceledAt?: number | null | undefined;
}

export interface FeedbackHubListInput {
  readonly app: string;
  readonly source?: FeedbackHubSource | undefined;
  readonly status?: FeedbackTriageStatus | undefined;
  readonly sentiment?: FeedbackSentiment | undefined;
  readonly since?: FeedbackSinceWindow | undefined;
  readonly q?: string | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  readonly redactPii?: boolean | undefined;
}

export interface FeedbackHubSummaryInput {
  readonly app: string;
  readonly since?: FeedbackSinceWindow | undefined;
  readonly redactPii?: boolean | undefined;
}

export interface FeedbackHubRankingsInput {
  readonly app: string;
  readonly since?: FeedbackSinceWindow | undefined;
}

export interface FeedbackHubUpdateTriageInput {
  readonly source: FeedbackHubSource;
  readonly id: string;
  readonly patch: FeedbackTriageUpdateRequest;
  readonly updatedBy: string | null;
}

export class FeedbackHubService extends Context.Service<FeedbackHubService>()(
  "@tx-agent-kit/feedback/hub/FeedbackHubService",
  {
    make: Effect.gen(function* () {
      const { client: db } = yield* ControlDatabase;

      const lookupUsers = (userIds: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const uniqueIds = [...new Set(userIds.filter((id) => id.length > 0))];
          const map = new Map<
            string,
            { readonly email: string; readonly name: string }
          >();
          if (uniqueIds.length === 0) return map;
          const rows = yield* attempt(() =>
            db
              .select({ id: user.id, email: user.email, name: user.name })
              .from(user)
              .where(inArray(user.id, uniqueIds)),
          );
          for (const row of rows) {
            map.set(row.id, { email: row.email, name: row.name });
          }
          return map;
        });

      const loadUnifiedData = (
        app: string,
        since: FeedbackSinceWindow,
        redactPii: boolean,
      ) =>
        Effect.gen(function* () {
          const threshold = sinceThresholdMs(since);

          const [
            triageRows,
            requestRows,
            reportRows,
            emailRows,
            cancellationRows,
            ratingRows,
          ] = yield* Effect.all([
            attempt(() => db.select().from(feedbackTriageStates)),
            attempt(() =>
              threshold !== null
                ? db
                    .select({
                      id: feedbackRequests.id,
                      userId: feedbackRequests.userId,
                      title: feedbackRequests.title,
                      description: feedbackRequests.description,
                      status: feedbackRequests.status,
                      createdAt: feedbackRequests.createdAt,
                      voteCount:
                        sql<number>`(select count(*) from feedback_votes where request_id = feedback_requests.id)`.mapWith(
                          Number,
                        ),
                    })
                    .from(feedbackRequests)
                    .where(gte(feedbackRequests.createdAt, threshold))
                    .orderBy(desc(feedbackRequests.createdAt))
                    .limit(500)
                : db
                    .select({
                      id: feedbackRequests.id,
                      userId: feedbackRequests.userId,
                      title: feedbackRequests.title,
                      description: feedbackRequests.description,
                      status: feedbackRequests.status,
                      createdAt: feedbackRequests.createdAt,
                      voteCount:
                        sql<number>`(select count(*) from feedback_votes where request_id = feedback_requests.id)`.mapWith(
                          Number,
                        ),
                    })
                    .from(feedbackRequests)
                    .orderBy(desc(feedbackRequests.createdAt))
                    .limit(500),
            ),
            attempt(() =>
              threshold !== null
                ? db
                    .select()
                    .from(feedbackReports)
                    .where(gte(feedbackReports.createdAt, threshold))
                    .orderBy(desc(feedbackReports.createdAt))
                    .limit(500)
                : db
                    .select()
                    .from(feedbackReports)
                    .orderBy(desc(feedbackReports.createdAt))
                    .limit(500),
            ),
            attempt(() =>
              threshold !== null
                ? db
                    .select()
                    .from(feedbackEmailResponses)
                    .where(gte(feedbackEmailResponses.updatedAt, threshold))
                    .orderBy(desc(feedbackEmailResponses.updatedAt))
                    .limit(500)
                : db
                    .select()
                    .from(feedbackEmailResponses)
                    .orderBy(desc(feedbackEmailResponses.updatedAt))
                    .limit(500),
            ),
            attempt(() =>
              threshold !== null
                ? db
                    .select()
                    .from(feedbackCancellationDetails)
                    .where(gte(feedbackCancellationDetails.updatedAt, threshold))
                    .orderBy(desc(feedbackCancellationDetails.updatedAt))
                    .limit(500)
                : db
                    .select()
                    .from(feedbackCancellationDetails)
                    .orderBy(desc(feedbackCancellationDetails.updatedAt))
                    .limit(500),
            ),
            attempt(() =>
              threshold !== null
                ? db
                    .select()
                    .from(feedbackRatings)
                    .where(gte(feedbackRatings.updatedAt, threshold))
                    .orderBy(desc(feedbackRatings.updatedAt))
                    .limit(2000)
                : db
                    .select()
                    .from(feedbackRatings)
                    .orderBy(desc(feedbackRatings.updatedAt))
                    .limit(2000),
            ),
          ]);

          const triageMap = new Map(
            triageRows.map((row) => [`${row.source}:${row.itemId}`, row]),
          );

          const userIds: string[] = [];
          for (const row of requestRows) userIds.push(row.userId);
          for (const row of reportRows) {
            if (row.userId) userIds.push(row.userId);
          }
          for (const row of emailRows) userIds.push(row.userId);
          for (const row of cancellationRows) {
            if (row.userId) userIds.push(row.userId);
          }
          const usersById = yield* lookupUsers(userIds);

          const applyIdentity = (email: string | null, name: string | null) => ({
            actorEmail: redactPii ? redactFeedbackEmail(email) : email,
            actorName: redactPii ? null : name,
          });

          const items: PrivateFeedbackItem[] = [];

          for (const row of requestRows) {
            const triage = triageMap.get(`feature_request:${row.id}`);
            const profile = usersById.get(row.userId);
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
                voteCount: row.voteCount,
              },
            });
          }

          for (const row of reportRows) {
            const triage = triageMap.get(`support_report:${row.id}`);
            const profile = row.userId ? usersById.get(row.userId) : undefined;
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

          for (const row of emailRows) {
            const triage = triageMap.get(`email_exit:${row.id}`);
            const profile = usersById.get(row.userId);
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

          for (const row of cancellationRows) {
            if (row.feedback === null && row.comment === null) {
              continue;
            }
            const triage = triageMap.get(`stripe_cancel:${row.id}`);
            const profile = row.userId ? usersById.get(row.userId) : undefined;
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
            (row) => row.feedback !== null || row.comment !== null,
          ).length;
          const emailWithDetails = emailRows.filter(
            (row) => row.details !== null && row.details.trim().length > 0,
          ).length;
          const reportsTriaged = reportRows.filter((row) => {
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

      return {
        submitReport: (
          userId: string | null,
          input: SubmitFeedbackReportPayload & {
            readonly actorEmail?: string | null | undefined;
            readonly actorName?: string | null | undefined;
          },
        ) =>
          Effect.gen(function* () {
            const message = input.message.trim();
            if (message.length === 0) {
              return yield* failure("invalid", "Feedback message is required.");
            }
            let actorEmail = normalizeOptionalText(input.actorEmail);
            let actorName = normalizeOptionalText(input.actorName);
            if (userId && (!actorEmail || !actorName)) {
              const profileRows = yield* attempt(() =>
                db
                  .select({ email: user.email, name: user.name })
                  .from(user)
                  .where(eq(user.id, userId))
                  .limit(1),
              );
              const profile = profileRows[0];
              if (profile) {
                actorEmail = actorEmail ?? profile.email;
                actorName = actorName ?? profile.name;
              }
            }
            const now = Date.now();
            const [row] = yield* attempt(() =>
              db
                .insert(feedbackReports)
                .values({
                  id: crypto.randomUUID(),
                  category: input.category,
                  message,
                  route: normalizeOptionalText(input.route),
                  viewport: normalizeOptionalText(input.viewport),
                  posthogReplayUrl: normalizeOptionalText(
                    input.posthogReplayUrl,
                  ),
                  actorEmail,
                  actorName,
                  userId,
                  status: "new",
                  createdAt: now,
                  updatedAt: now,
                })
                .returning(),
            );
            return yield* required(row, "Feedback report was not created.");
          }),

        getEmailFeedbackSession: (input: {
          readonly userId: string;
          readonly source: EmailFeedbackSource;
        }): Effect.Effect<EmailFeedbackSessionResponse, DomainError> =>
          Effect.gen(function* () {
            const rows = yield* attempt(() =>
              db
                .select()
                .from(feedbackEmailResponses)
                .where(
                  and(
                    eq(feedbackEmailResponses.userId, input.userId),
                    eq(feedbackEmailResponses.source, input.source),
                  ),
                )
                .limit(1),
            );
            const existing = rows[0];
            return {
              valid: true,
              source: input.source,
              existingReason: existing?.reason ?? null,
              existingDetails: existing?.details ?? null,
              reasons: [...EMAIL_FEEDBACK_REASON_OPTIONS],
            };
          }),

        submitEmailFeedback: (input: {
          readonly userId: string;
          readonly email?: string | null | undefined;
          readonly source: EmailFeedbackSource;
          readonly reason: string;
          readonly details?: string | null | undefined;
        }): Effect.Effect<SubmitEmailFeedbackResponse, DomainError> =>
          Effect.gen(function* () {
            const reason = input.reason.trim();
            if (reason.length === 0) {
              return yield* failure("invalid", "Feedback reason is required.");
            }
            let resolvedEmail = normalizeOptionalText(input.email);
            if (!resolvedEmail) {
              const profileRows = yield* attempt(() =>
                db
                  .select({ email: user.email })
                  .from(user)
                  .where(eq(user.id, input.userId))
                  .limit(1),
              );
              resolvedEmail = profileRows[0]?.email ?? null;
            }
            const existingRows = yield* attempt(() =>
              db
                .select()
                .from(feedbackEmailResponses)
                .where(
                  and(
                    eq(feedbackEmailResponses.userId, input.userId),
                    eq(feedbackEmailResponses.source, input.source),
                  ),
                )
                .limit(1),
            );
            const existing = existingRows[0];
            const nextDetails =
              input.details !== undefined
                ? normalizeOptionalText(input.details)
                : (existing?.details ?? null);
            const now = Date.now();
            const [row] = yield* attempt(() =>
              db
                .insert(feedbackEmailResponses)
                .values({
                  id: existing?.id ?? crypto.randomUUID(),
                  userId: input.userId,
                  email: resolvedEmail,
                  source: input.source,
                  reason,
                  details: nextDetails,
                  createdAt: existing?.createdAt ?? now,
                  updatedAt: now,
                })
                .onConflictDoUpdate({
                  target: [
                    feedbackEmailResponses.userId,
                    feedbackEmailResponses.source,
                  ],
                  set: {
                    email: resolvedEmail,
                    reason,
                    details: nextDetails,
                    updatedAt: now,
                  },
                })
                .returning(),
            );
            const saved = yield* required(
              row,
              "Email feedback response was not recorded.",
            );
            return {
              recorded: true,
              id: saved.id,
              source: saved.source,
              reason: saved.reason,
              details: saved.details,
              updatedAt: new Date(saved.updatedAt).toISOString(),
            };
          }),

        recordCancellationFeedback: (input: RecordCancellationFeedbackInput) =>
          Effect.gen(function* () {
            const now = Date.now();
            const reason = normalizeOptionalText(input.reason);
            const feedback = normalizeOptionalText(input.feedback);
            const comment = normalizeOptionalText(input.comment);
            const [row] = yield* attempt(() =>
              db
                .insert(feedbackCancellationDetails)
                .values({
                  id: crypto.randomUUID(),
                  stripeSubscriptionId: input.stripeSubscriptionId,
                  userId: normalizeOptionalText(input.userId),
                  organizationId: input.organizationId,
                  reason,
                  feedback,
                  comment,
                  canceledAt: input.canceledAt ?? null,
                  createdAt: now,
                  updatedAt: now,
                })
                .onConflictDoUpdate({
                  target: feedbackCancellationDetails.stripeSubscriptionId,
                  set: {
                    ...(input.userId !== undefined
                      ? { userId: normalizeOptionalText(input.userId) }
                      : {}),
                    organizationId: input.organizationId,
                    reason,
                    feedback,
                    comment,
                    canceledAt: input.canceledAt ?? null,
                    updatedAt: now,
                  },
                })
                .returning(),
            );
            return yield* required(
              row,
              "Cancellation feedback was not recorded.",
            );
          }),

        upsertRating: (userId: string, input: UpsertFeedbackRatingPayload) =>
          Effect.gen(function* () {
            const surface = input.surface.trim();
            const targetKey = input.targetKey.trim();
            if (surface.length === 0 || targetKey.length === 0) {
              return yield* failure(
                "invalid",
                "Rating surface and targetKey are required.",
              );
            }
            if (
              !Number.isSafeInteger(input.rating) ||
              input.rating < 1 ||
              input.rating > 5
            ) {
              return yield* failure(
                "invalid",
                "Rating must be an integer between 1 and 5.",
              );
            }
            const now = Date.now();
            const reasonTag = normalizeOptionalText(input.reasonTag);
            const note = normalizeOptionalText(input.note);
            const [row] = yield* attempt(() =>
              db
                .insert(feedbackRatings)
                .values({
                  id: crypto.randomUUID(),
                  surface,
                  targetKey,
                  userId,
                  rating: input.rating,
                  reasonTag,
                  note,
                  createdAt: now,
                  updatedAt: now,
                })
                .onConflictDoUpdate({
                  target: [
                    feedbackRatings.surface,
                    feedbackRatings.targetKey,
                    feedbackRatings.userId,
                  ],
                  set: {
                    rating: input.rating,
                    reasonTag,
                    note,
                    updatedAt: now,
                  },
                })
                .returning(),
            );
            return yield* required(row, "Feedback rating was not saved.");
          }),

        getSummary: (input: FeedbackHubSummaryInput) =>
          Effect.gen(function* () {
            const since = input.since ?? "30d";
            const redactPii = input.redactPii ?? false;
            const { items, responseRates } = yield* loadUnifiedData(
              input.app,
              since,
              redactPii,
            );
            return buildFeedbackSummary({
              app: input.app,
              since,
              items,
              responseRates,
            });
          }),

        listItems: (input: FeedbackHubListInput) =>
          Effect.gen(function* () {
            const since = input.since ?? "30d";
            const redactPii = input.redactPii ?? false;
            const { items } = yield* loadUnifiedData(
              input.app,
              since,
              redactPii,
            );
            return filterAndPaginateFeedbackItems(items, {
              app: input.app,
              source: input.source,
              status: input.status,
              sentiment: input.sentiment,
              q: input.q,
              limit: input.limit,
              cursor: input.cursor,
            });
          }),

        getRankings: (input: FeedbackHubRankingsInput) =>
          Effect.gen(function* () {
            const since = input.since ?? "all";
            const threshold = sinceThresholdMs(since);
            const rows = yield* attempt(() =>
              threshold !== null
                ? db
                    .select({
                      surface: feedbackRatings.surface,
                      targetKey: feedbackRatings.targetKey,
                      rating: feedbackRatings.rating,
                      reasonTag: feedbackRatings.reasonTag,
                      updatedAt: feedbackRatings.updatedAt,
                    })
                    .from(feedbackRatings)
                    .where(gte(feedbackRatings.updatedAt, threshold))
                    .limit(5000)
                : db
                    .select({
                      surface: feedbackRatings.surface,
                      targetKey: feedbackRatings.targetKey,
                      rating: feedbackRatings.rating,
                      reasonTag: feedbackRatings.reasonTag,
                      updatedAt: feedbackRatings.updatedAt,
                    })
                    .from(feedbackRatings)
                    .limit(5000),
            );
            return computeFeedbackRankings(rows, {
              app: input.app,
              since,
            });
          }),

        updateTriage: (
          input: FeedbackHubUpdateTriageInput,
        ): Effect.Effect<FeedbackTriageUpdateResponse, DomainError> =>
          Effect.gen(function* () {
            const id = input.id.trim();
            if (id.length === 0 || id.length > 120) {
              return yield* failure("invalid", "Invalid feedback item ID.");
            }
            if (
              input.patch.status === undefined &&
              input.patch.triageNote === undefined &&
              input.patch.linearIssueUrl === undefined
            ) {
              return yield* failure(
                "invalid",
                "At least one of status, triageNote, or linearIssueUrl must be provided.",
              );
            }

            const existingRows = yield* attempt(() =>
              db
                .select()
                .from(feedbackTriageStates)
                .where(
                  and(
                    eq(feedbackTriageStates.source, input.source),
                    eq(feedbackTriageStates.itemId, id),
                  ),
                )
                .limit(1),
            );
            const existing = existingRows[0];

            const nextStatus: FeedbackTriageStatus =
              input.patch.status ?? existing?.status ?? "new";
            const nextNote =
              input.patch.triageNote !== undefined
                ? normalizeOptionalText(input.patch.triageNote)
                : (existing?.triageNote ?? null);
            const nextLinear =
              input.patch.linearIssueUrl !== undefined
                ? normalizeOptionalText(input.patch.linearIssueUrl)
                : (existing?.linearIssueUrl ?? null);
            const now = Date.now();

            yield* attempt(() =>
              db
                .insert(feedbackTriageStates)
                .values({
                  source: input.source,
                  itemId: id,
                  status: nextStatus,
                  triageNote: nextNote,
                  linearIssueUrl: nextLinear,
                  updatedBy: input.updatedBy,
                  updatedAt: now,
                })
                .onConflictDoUpdate({
                  target: [
                    feedbackTriageStates.source,
                    feedbackTriageStates.itemId,
                  ],
                  set: {
                    status: nextStatus,
                    triageNote: nextNote,
                    linearIssueUrl: nextLinear,
                    updatedBy: input.updatedBy,
                    updatedAt: now,
                  },
                }),
            );

            if (input.source === "support_report") {
              yield* attempt(() =>
                db
                  .update(feedbackReports)
                  .set({
                    status: nextStatus,
                    updatedAt: now,
                  })
                  .where(eq(feedbackReports.id, id)),
              );
            }

            return {
              updated: true,
              source: input.source,
              id,
              status: nextStatus,
              triageNote: nextNote,
              linearIssueUrl: nextLinear,
              updatedAt: new Date(now).toISOString(),
            };
          }),
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}
