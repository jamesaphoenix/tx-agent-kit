import { Schema, SchemaTransformation } from "effect";
import { defineListQuery, Filter } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";

export const FeedbackStatusSchema = Schema.Literals([
  "open",
  "planned",
  "in_progress",
  "done",
  "declined",
]);

export const FeedbackSchema = Schema.Struct({
  id: Schema.String,
  userId: Schema.String,
  title: Schema.String,
  description: Schema.String,
  status: FeedbackStatusSchema,
  createdAt: Schema.Int,
  voteCount: Schema.Finite,
});
export type FeedbackRecord = typeof FeedbackSchema.Type;

export const CreateFeedback = Schema.Struct({
  title: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(200)),
  ),
  description: Schema.String.pipe(Schema.check(Schema.isMaxLength(10000))),
});

export const FeedbackCommentSchema = Schema.Struct({
  id: Schema.String,
  requestId: Schema.String,
  userId: Schema.String,
  body: Schema.String,
  createdAt: Schema.Int,
});
export type FeedbackCommentRecord = typeof FeedbackCommentSchema.Type;

/** Transitional aliases for Wave 1 compatibility. */
export const Feedback = FeedbackSchema;
export const FeedbackComment = FeedbackCommentSchema;

export const FeedbackListQuery = defineListQuery({
  name: "feedback.requests",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "title", "status", "id"],
  filters: {
    status: Filter.enum(["open", "planned", "in_progress", "done", "declined"]),
    title: Filter.text(),
    userId: Filter.text(),
  },
});

export const FeedbackPageSchema = FeedbackListQuery.PageSchema(FeedbackSchema);

export const FeedbackErrors = AppHttpErrors;

// ---------------------------------------------------------------------------
// Feedback Growth Hub contracts (browser-safe)
// ---------------------------------------------------------------------------

export const FEEDBACK_HUB_SOURCES = [
  "feature_request",
  "support_report",
  "email_exit",
  "stripe_cancel",
] as const;

export const FEEDBACK_TRIAGE_STATUSES = [
  "new",
  "reviewed",
  "resolved",
  "ignored",
] as const;

export const FEEDBACK_SENTIMENTS = [
  "positive",
  "neutral",
  "negative",
] as const;

export const FEEDBACK_SINCE_WINDOWS = ["7d", "30d", "90d", "all"] as const;

export const EMAIL_FEEDBACK_SOURCES = [
  "trial_exit",
  "cancellation",
  "check_in",
] as const;

export const FeedbackHubSourceSchema = Schema.Literals(FEEDBACK_HUB_SOURCES);
export type FeedbackHubSource = typeof FeedbackHubSourceSchema.Type;

export const FeedbackTriageStatusSchema = Schema.Literals(
  FEEDBACK_TRIAGE_STATUSES,
);
export type FeedbackTriageStatus = typeof FeedbackTriageStatusSchema.Type;

export const FeedbackSentimentSchema = Schema.Literals(FEEDBACK_SENTIMENTS);
export type FeedbackSentiment = typeof FeedbackSentimentSchema.Type;

export const FeedbackSinceWindowSchema = Schema.Literals(
  FEEDBACK_SINCE_WINDOWS,
);
export type FeedbackSinceWindow = typeof FeedbackSinceWindowSchema.Type;

export const FeedbackActorRoleSchema = Schema.Literals([
  "user",
  "admin",
  "guest",
]);
export type FeedbackActorRole = typeof FeedbackActorRoleSchema.Type;

export const FeedbackReportCategorySchema = Schema.Literals([
  "bug",
  "feedback",
  "feature_request",
]);
export type FeedbackReportCategory = typeof FeedbackReportCategorySchema.Type;

export const EmailFeedbackSourceSchema = Schema.Literals(
  EMAIL_FEEDBACK_SOURCES,
);
export type EmailFeedbackSource = typeof EmailFeedbackSourceSchema.Type;

export const FeedbackContextValueSchema = Schema.Union([
  Schema.String,
  Schema.Number,
  Schema.Boolean,
  Schema.Null,
]);
export type FeedbackContextValue = typeof FeedbackContextValueSchema.Type;

export const QueryBooleanSchema = Schema.Literals(["true", "false"]).pipe(
  Schema.decodeTo(
    Schema.Boolean,
    SchemaTransformation.transform({
      decode: (value) => value === "true",
      encode: (value) => (value ? "true" : "false"),
    }),
  ),
);

export const QueryLimitSchema = Schema.FiniteFromString.pipe(
  Schema.check(Schema.isInt()),
  Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
);

export const PrivateFeedbackItemSchema = Schema.Struct({
  id: Schema.String,
  app: Schema.String,
  source: FeedbackHubSourceSchema,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  status: FeedbackTriageStatusSchema,
  triageNote: Schema.NullOr(Schema.String),
  linearIssueUrl: Schema.NullOr(Schema.String),
  actorRole: FeedbackActorRoleSchema,
  actorEmail: Schema.NullOr(Schema.String),
  actorName: Schema.NullOr(Schema.String),
  rating: Schema.NullOr(Schema.Number),
  sentiment: FeedbackSentimentSchema,
  category: Schema.NullOr(Schema.String),
  summary: Schema.String,
  details: Schema.NullOr(Schema.String),
  context: Schema.Record(Schema.String, FeedbackContextValueSchema),
});
export type PrivateFeedbackItem = typeof PrivateFeedbackItemSchema.Type;

export const FeedbackSourceCountSchema = Schema.Struct({
  source: FeedbackHubSourceSchema,
  count: Schema.Number,
  untriagedCount: Schema.Number,
});
export type FeedbackSourceCount = typeof FeedbackSourceCountSchema.Type;

export const FeedbackResponseRateSchema = Schema.Struct({
  channel: Schema.String,
  label: Schema.String,
  asked: Schema.Number,
  answered: Schema.Number,
  ratePercent: Schema.Number,
});
export type FeedbackResponseRate = typeof FeedbackResponseRateSchema.Type;

export const FeedbackTopReasonSchema = Schema.Struct({
  source: FeedbackHubSourceSchema,
  category: Schema.String,
  count: Schema.Number,
});
export type FeedbackTopReason = typeof FeedbackTopReasonSchema.Type;

export const PrivateFeedbackSummaryResponseSchema = Schema.Struct({
  app: Schema.String,
  since: FeedbackSinceWindowSchema,
  generatedAt: Schema.String,
  totals: Schema.Struct({
    totalItems: Schema.Number,
    untriagedCount: Schema.Number,
    byStatus: Schema.Struct({
      new: Schema.Number,
      reviewed: Schema.Number,
      resolved: Schema.Number,
      ignored: Schema.Number,
    }),
    bySentiment: Schema.Struct({
      positive: Schema.Number,
      neutral: Schema.Number,
      negative: Schema.Number,
    }),
    bySource: Schema.Array(FeedbackSourceCountSchema),
  }),
  responseRates: Schema.Array(FeedbackResponseRateSchema),
  topReasons: Schema.Array(FeedbackTopReasonSchema),
  highlights: Schema.Struct({
    latestNegative: Schema.Array(PrivateFeedbackItemSchema),
  }),
});
export type PrivateFeedbackSummaryResponse =
  typeof PrivateFeedbackSummaryResponseSchema.Type;

export const PrivateFeedbackItemsResponseSchema = Schema.Struct({
  app: Schema.String,
  items: Schema.Array(PrivateFeedbackItemSchema),
  nextCursor: Schema.NullOr(Schema.String),
  totalMatching: Schema.Number,
});
export type PrivateFeedbackItemsResponse =
  typeof PrivateFeedbackItemsResponseSchema.Type;

export const FeedbackRatingRankingItemSchema = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  votes: Schema.Number,
  averageRating: Schema.Number,
  positiveRatePercent: Schema.Number,
  distribution: Schema.Struct({
    "1": Schema.Number,
    "2": Schema.Number,
    "3": Schema.Number,
    "4": Schema.Number,
    "5": Schema.Number,
  }),
  reasonTags: Schema.Record(Schema.String, Schema.Number),
  recentVotes7d: Schema.Number,
  recentAverage7d: Schema.NullOr(Schema.Number),
});
export type FeedbackRatingRankingItem =
  typeof FeedbackRatingRankingItemSchema.Type;

export const PrivateFeedbackRankingsResponseSchema = Schema.Struct({
  app: Schema.String,
  kind: Schema.Literal("ratings"),
  since: FeedbackSinceWindowSchema,
  totalVotes: Schema.Number,
  items: Schema.Array(FeedbackRatingRankingItemSchema),
});
export type PrivateFeedbackRankingsResponse =
  typeof PrivateFeedbackRankingsResponseSchema.Type;

export const FeedbackTriageUpdateRequestSchema = Schema.Struct({
  status: Schema.optional(FeedbackTriageStatusSchema),
  triageNote: Schema.optional(
    Schema.NullOr(Schema.String.pipe(Schema.check(Schema.isMaxLength(2000)))),
  ),
  linearIssueUrl: Schema.optional(
    Schema.NullOr(Schema.String.pipe(Schema.check(Schema.isMaxLength(500)))),
  ),
});
export type FeedbackTriageUpdateRequest =
  typeof FeedbackTriageUpdateRequestSchema.Type;

export const FeedbackTriageUpdateResponseSchema = Schema.Struct({
  updated: Schema.Boolean,
  source: FeedbackHubSourceSchema,
  id: Schema.String,
  status: FeedbackTriageStatusSchema,
  triageNote: Schema.NullOr(Schema.String),
  linearIssueUrl: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});
export type FeedbackTriageUpdateResponse =
  typeof FeedbackTriageUpdateResponseSchema.Type;

// ---------------------------------------------------------------------------
// In-app reports and micro-ratings
// ---------------------------------------------------------------------------

export const SubmitFeedbackReportInput = Schema.Struct({
  category: FeedbackReportCategorySchema,
  message: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(5000)),
  ),
  route: Schema.optional(
    Schema.NullOr(Schema.String.pipe(Schema.check(Schema.isMaxLength(500)))),
  ),
  viewport: Schema.optional(
    Schema.NullOr(Schema.String.pipe(Schema.check(Schema.isMaxLength(64)))),
  ),
  posthogReplayUrl: Schema.optional(
    Schema.NullOr(Schema.String.pipe(Schema.check(Schema.isMaxLength(1000)))),
  ),
});
export type SubmitFeedbackReportPayload = typeof SubmitFeedbackReportInput.Type;

export const FeedbackReportSchema = Schema.Struct({
  id: Schema.String,
  category: FeedbackReportCategorySchema,
  message: Schema.String,
  route: Schema.NullOr(Schema.String),
  viewport: Schema.NullOr(Schema.String),
  posthogReplayUrl: Schema.NullOr(Schema.String),
  actorEmail: Schema.NullOr(Schema.String),
  actorName: Schema.NullOr(Schema.String),
  userId: Schema.NullOr(Schema.String),
  status: FeedbackTriageStatusSchema,
  createdAt: Schema.Int,
  updatedAt: Schema.Int,
});
export type FeedbackReportRecord = typeof FeedbackReportSchema.Type;

export const UpsertFeedbackRatingInput = Schema.Struct({
  surface: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(80)),
  ),
  targetKey: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(160)),
  ),
  rating: Schema.Finite.pipe(
    Schema.check(Schema.isInt()),
    Schema.check(Schema.isBetween({ minimum: 1, maximum: 5 })),
  ),
  reasonTag: Schema.optional(
    Schema.NullOr(Schema.String.pipe(Schema.check(Schema.isMaxLength(80)))),
  ),
  note: Schema.optional(
    Schema.NullOr(Schema.String.pipe(Schema.check(Schema.isMaxLength(2000)))),
  ),
});
export type UpsertFeedbackRatingPayload = typeof UpsertFeedbackRatingInput.Type;

export const FeedbackRatingSchema = Schema.Struct({
  id: Schema.String,
  surface: Schema.String,
  targetKey: Schema.String,
  userId: Schema.String,
  rating: Schema.Int,
  reasonTag: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  createdAt: Schema.Int,
  updatedAt: Schema.Int,
});
export type FeedbackRatingRecord = typeof FeedbackRatingSchema.Type;

// ---------------------------------------------------------------------------
// 1-Click signed email feedback contracts
// ---------------------------------------------------------------------------

export const EmailFeedbackReasonOptionSchema = Schema.Struct({
  reason: Schema.String,
  label: Schema.String,
});
export type EmailFeedbackReasonOption =
  typeof EmailFeedbackReasonOptionSchema.Type;

export const EMAIL_FEEDBACK_REASON_OPTIONS: ReadonlyArray<EmailFeedbackReasonOption> =
  [
    { reason: "too_expensive", label: "Too expensive for our budget" },
    { reason: "missing_features", label: "Missing a feature we need" },
    { reason: "too_complex", label: "Hard to set up or use" },
    { reason: "not_needed_now", label: "Not the right time" },
    { reason: "switched_alternative", label: "Switched to another tool" },
    { reason: "other", label: "Something else" },
  ];

export const EmailFeedbackSessionQuerySchema = Schema.Struct({
  token: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(2000)),
  ),
});

export const EmailFeedbackSessionResponseSchema = Schema.Struct({
  valid: Schema.Boolean,
  source: EmailFeedbackSourceSchema,
  existingReason: Schema.NullOr(Schema.String),
  existingDetails: Schema.NullOr(Schema.String),
  reasons: Schema.Array(EmailFeedbackReasonOptionSchema),
});
export type EmailFeedbackSessionResponse =
  typeof EmailFeedbackSessionResponseSchema.Type;

export const SubmitEmailFeedbackInput = Schema.Struct({
  token: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(2000)),
  ),
  reason: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(120)),
  ),
  details: Schema.optional(
    Schema.NullOr(Schema.String.pipe(Schema.check(Schema.isMaxLength(2000)))),
  ),
});
export type SubmitEmailFeedbackPayload = typeof SubmitEmailFeedbackInput.Type;

export const SubmitEmailFeedbackResponseSchema = Schema.Struct({
  recorded: Schema.Boolean,
  id: Schema.String,
  source: EmailFeedbackSourceSchema,
  reason: Schema.String,
  details: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});
export type SubmitEmailFeedbackResponse =
  typeof SubmitEmailFeedbackResponseSchema.Type;
