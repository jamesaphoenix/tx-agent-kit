import {
  EdgeApi,
  FeedbackHubSourceSchema,
  FeedbackSentimentSchema,
  FeedbackSinceWindowSchema,
  FeedbackTriageStatusSchema,
} from "@tx-agent-kit/application/api";
import { Layer, Option, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import {
  AdminFeedbackTag,
  EmailFeedbackTag,
  FeaturesTag,
  FeedbackCommentsTag,
  FeedbackTag,
} from "./tags";

const decodeSource = Schema.decodeUnknownOption(FeedbackHubSourceSchema);
const decodeStatus = Schema.decodeUnknownOption(FeedbackTriageStatusSchema);
const decodeSentiment = Schema.decodeUnknownOption(FeedbackSentimentSchema);

export class FeaturesQuery extends UiHttpApi.QueryService<FeaturesQuery>()(
  "features/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "features",
    endpoint: "listFeatures",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "30 seconds",
    tags: [FeaturesTag],
  },
) {}

export class CreateFeatureCommand extends UiHttpApi.CommandService<CreateFeatureCommand>()(
  "features/Create",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "features",
    endpoint: "createFeature",
    invalidates: () => [FeaturesTag],
  },
) {}

export class VoteFeatureCommand extends UiHttpApi.CommandService<VoteFeatureCommand>()(
  "features/Vote",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "features",
    endpoint: "voteFeature",
    invalidates: () => [FeaturesTag],
  },
) {}

export class SetFeatureStatusCommand extends UiHttpApi.CommandService<SetFeatureStatusCommand>()(
  "features/SetStatus",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "features",
    endpoint: "setFeatureStatus",
    invalidates: () => [FeaturesTag],
  },
) {}

export class FeedbackQuery extends UiHttpApi.QueryService<FeedbackQuery>()(
  "feedback/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "feedbackPublic",
    endpoint: "listFeedback",
    staleTime: "30 seconds",
    tags: [FeedbackTag],
  },
) {}

export class FeedbackAccessQuery extends UiHttpApi.QueryService<FeedbackAccessQuery>()(
  "feedback/Access",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "feedback",
    endpoint: "getFeedbackAccess",
    staleTime: "1 minute",
    tags: [FeedbackTag],
  },
) {}

export class FeedbackCommentsQuery extends UiHttpApi.QueryService<FeedbackCommentsQuery>()(
  "feedback/Comments",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "feedbackPublic",
    endpoint: "listFeedbackComments",
    args: { id: Schema.String },
    request: ({ id }) => ({ params: { id } }),
    staleTime: "15 seconds",
    tags: [FeedbackCommentsTag],
  },
) {}

export class CreateFeedbackCommand extends UiHttpApi.CommandService<CreateFeedbackCommand>()(
  "feedback/Create",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "feedback",
    endpoint: "createFeedback",
    invalidates: () => [FeedbackTag, AdminFeedbackTag],
  },
) {}

export class VoteFeedbackCommand extends UiHttpApi.CommandService<VoteFeedbackCommand>()(
  "feedback/Vote",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "feedback",
    endpoint: "voteFeedback",
    invalidates: () => [FeedbackTag],
  },
) {}

export class UnvoteFeedbackCommand extends UiHttpApi.CommandService<UnvoteFeedbackCommand>()(
  "feedback/Unvote",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "feedback",
    endpoint: "unvoteFeedback",
    invalidates: () => [FeedbackTag],
  },
) {}

export class SetFeedbackStatusCommand extends UiHttpApi.CommandService<SetFeedbackStatusCommand>()(
  "feedback/SetStatus",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "feedback",
    endpoint: "feedbackStatus",
    invalidates: () => [FeedbackTag, AdminFeedbackTag],
  },
) {}

export class CommentFeedbackCommand extends UiHttpApi.CommandService<CommentFeedbackCommand>()(
  "feedback/Comment",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "feedback",
    endpoint: "commentFeedback",
    invalidates: () => [FeedbackCommentsTag],
  },
) {}

export class SubmitFeedbackReportCommand extends UiHttpApi.CommandService<SubmitFeedbackReportCommand>()(
  "feedback/SubmitReport",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "feedback",
    endpoint: "submitFeedbackReport",
    invalidates: () => [AdminFeedbackTag],
  },
) {}

export class UpsertFeedbackRatingCommand extends UiHttpApi.CommandService<UpsertFeedbackRatingCommand>()(
  "feedback/UpsertRating",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "feedback",
    endpoint: "upsertFeedbackRating",
    invalidates: () => [AdminFeedbackTag],
  },
) {}

export class EmailFeedbackSessionQuery extends UiHttpApi.QueryService<EmailFeedbackSessionQuery>()(
  "feedback/EmailSession",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "feedbackPublic",
    endpoint: "getEmailFeedbackSession",
    args: { token: Schema.String },
    request: ({ token }) => ({ query: { token } }),
    staleTime: "30 seconds",
    tags: [EmailFeedbackTag],
  },
) {}

export class SubmitEmailFeedbackCommand extends UiHttpApi.CommandService<SubmitEmailFeedbackCommand>()(
  "feedback/EmailSubmit",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "feedbackPublic",
    endpoint: "submitEmailFeedback",
    invalidates: () => [EmailFeedbackTag, AdminFeedbackTag],
  },
) {}

export class AdminFeedbackSummaryQuery extends UiHttpApi.QueryService<AdminFeedbackSummaryQuery>()(
  "adminFeedback/Summary",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "admin",
    endpoint: "getAdminFeedbackSummary",
    args: {
      since: FeedbackSinceWindowSchema,
      redactPii: Schema.Boolean,
    },
    request: ({ since, redactPii }) => ({
      query: { since, redactPii },
    }),
    staleTime: "15 seconds",
    tags: [AdminFeedbackTag],
  },
) {}

export class AdminFeedbackItemsQuery extends UiHttpApi.QueryService<AdminFeedbackItemsQuery>()(
  "adminFeedback/Items",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "admin",
    endpoint: "listAdminFeedbackItems",
    args: {
      since: FeedbackSinceWindowSchema,
      source: Schema.String,
      status: Schema.String,
      sentiment: Schema.String,
      q: Schema.String,
      redactPii: Schema.Boolean,
    },
    request: ({ since, source, status, sentiment, q, redactPii }) => {
      const sourceOpt = source ? decodeSource(source) : Option.none();
      const statusOpt = status ? decodeStatus(status) : Option.none();
      const sentimentOpt = sentiment ? decodeSentiment(sentiment) : Option.none();
      const trimmedQ = q.trim();
      return {
        query: {
          since,
          redactPii,
          ...(Option.isSome(sourceOpt) ? { source: sourceOpt.value } : {}),
          ...(Option.isSome(statusOpt) ? { status: statusOpt.value } : {}),
          ...(Option.isSome(sentimentOpt)
            ? { sentiment: sentimentOpt.value }
            : {}),
          ...(trimmedQ.length > 0 ? { q: trimmedQ } : {}),
        },
      };
    },
    staleTime: "15 seconds",
    tags: [AdminFeedbackTag],
  },
) {}

export class AdminFeedbackRankingsQuery extends UiHttpApi.QueryService<AdminFeedbackRankingsQuery>()(
  "adminFeedback/Rankings",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "admin",
    endpoint: "getAdminFeedbackRankings",
    args: {
      since: FeedbackSinceWindowSchema,
    },
    request: ({ since }) => ({ query: { since } }),
    staleTime: "30 seconds",
    tags: [AdminFeedbackTag],
  },
) {}

export class UpdateAdminFeedbackTriageCommand extends UiHttpApi.CommandService<UpdateAdminFeedbackTriageCommand>()(
  "adminFeedback/UpdateTriage",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "admin",
    endpoint: "updateAdminFeedbackTriage",
    invalidates: () => [AdminFeedbackTag],
  },
) {}

export const FeaturesAndFeedbackLayer = Layer.mergeAll(
  FeaturesQuery.layer,
  CreateFeatureCommand.layer,
  VoteFeatureCommand.layer,
  SetFeatureStatusCommand.layer,
  FeedbackQuery.layer,
  FeedbackAccessQuery.layer,
  FeedbackCommentsQuery.layer,
  CreateFeedbackCommand.layer,
  VoteFeedbackCommand.layer,
  UnvoteFeedbackCommand.layer,
  SetFeedbackStatusCommand.layer,
  CommentFeedbackCommand.layer,
  SubmitFeedbackReportCommand.layer,
  UpsertFeedbackRatingCommand.layer,
  EmailFeedbackSessionQuery.layer,
  SubmitEmailFeedbackCommand.layer,
  AdminFeedbackSummaryQuery.layer,
  AdminFeedbackItemsQuery.layer,
  AdminFeedbackRankingsQuery.layer,
  UpdateAdminFeedbackTriageCommand.layer,
);
