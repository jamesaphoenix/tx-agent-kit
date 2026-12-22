import { EdgeApi } from "@tx-agent-kit/application/api";
import { Layer, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import {
  AdminFeedbackTag,
  EmailFeedbackTag,
  FeedbackCommentsTag,
  FeedbackTag,
} from "@/lib/query-tags";

export class FeedbackQuery extends UiHttpApi.QueryService<FeedbackQuery>()(
  "feedback/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "feedbackPublic",
    endpoint: "listFeedback",
    args: {},
    request: () => ({ query: {} }),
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

export const FeedbackLayer = Layer.mergeAll(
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
);
