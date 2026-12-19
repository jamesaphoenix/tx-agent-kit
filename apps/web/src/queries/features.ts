import { EdgeApi } from "@tx-agent-kit/application/api";
import { Layer, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import { FeaturesTag, FeedbackCommentsTag, FeedbackTag } from "./tags";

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
    invalidates: () => [FeedbackTag],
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
    invalidates: () => [FeedbackTag],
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
);
