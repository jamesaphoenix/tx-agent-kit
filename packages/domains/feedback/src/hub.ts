import { user } from "@tx-agent-kit/auth";
import {
  ControlDatabase,
  attempt,
  failure,
  required,
  type DomainError,
} from "@tx-agent-kit/runtime";
import { and, eq, gte } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import {
  EMAIL_FEEDBACK_REASON_OPTIONS,
  type EmailFeedbackSessionResponse,
  type EmailFeedbackSource,
  type FeedbackHubSource,
  type FeedbackRatingRecord,
  type FeedbackReportRecord,
  type FeedbackSentiment,
  type FeedbackSinceWindow,
  type FeedbackTriageStatus,
  type FeedbackTriageUpdateRequest,
  type FeedbackTriageUpdateResponse,
  type SubmitEmailFeedbackResponse,
  type SubmitFeedbackReportPayload,
  type UpsertFeedbackRatingPayload,
} from "./api";
import {
  sinceThresholdMs,
  computeFeedbackRankings,
  buildFeedbackSummary,
  filterAndPaginateFeedbackItems,
  normalizeOptionalText,
} from "./hub-analytics";
import { makeUnifiedFeedbackLoader } from "./hub-items";
import { feedbackRatings, feedbackReports } from "./schema";
import {
  feedbackCancellationDetails,
  feedbackEmailResponses,
  feedbackTriageStates,
} from "./schema.internal";
export {
  redactFeedbackEmail,
  sinceThresholdMs,
  encodeFeedbackCursor,
  decodeFeedbackCursor,
  type FeedbackRatingRowInput,
  computeFeedbackRankings,
  buildFeedbackSummary,
  filterAndPaginateFeedbackItems,
} from "./hub-analytics";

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

      const loadUnifiedData = makeUnifiedFeedbackLoader(db);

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
