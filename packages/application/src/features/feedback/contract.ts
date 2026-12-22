import {
  CreateFeedback,
  EmailFeedbackSessionQuerySchema,
  EmailFeedbackSessionResponseSchema,
  FeedbackCommentSchema,
  FeedbackRatingSchema,
  FeedbackReportSchema,
  FeedbackSchema,
  SubmitEmailFeedbackInput,
  SubmitEmailFeedbackResponseSchema,
  SubmitFeedbackReportInput,
  UpsertFeedbackRatingInput,
} from "@tx-agent-kit/feedback/api";
import { Schema } from "effect";
import {
  ApiOkSchema,
  bodyContract,
  contract,
  DELETE,
  idParams,
  publicGroup,
  READ,
  rootBodyContract,
  rootContract,
  rootListContract,
  rootQueryContract,
  signedInGroup,
  WRITE,
  WRITE_IDEMPOTENT,
} from "../../platform/contract";

export const listFeedback = rootListContract({
  id: "listFeedback",
  group: "feedbackPublic",
  command: "feedback list",
  path: "/api/feedback",
  access: "public",
  effects: READ,
  output: Schema.Array(FeedbackSchema),
});

export const listFeedbackComments = contract("GET", {
  id: "listFeedbackComments",
  group: "feedbackPublic",
  command: "feedback comments",
  path: "/api/feedback/:id/comments",
  access: "public",
  effects: READ,
  params: idParams,
  output: Schema.Array(FeedbackCommentSchema),
});

export const getEmailFeedbackSession = rootQueryContract({
  id: "getEmailFeedbackSession",
  group: "feedbackPublic",
  command: "feedback email-session",
  path: "/v1/email/feedback",
  access: "public",
  effects: READ,
  protocol: "email-feedback",
  query: EmailFeedbackSessionQuerySchema,
  output: EmailFeedbackSessionResponseSchema,
});

export const submitEmailFeedback = rootBodyContract("POST", {
  id: "submitEmailFeedback",
  group: "feedbackPublic",
  command: "feedback email-submit",
  path: "/v1/email/feedback",
  access: "public",
  effects: WRITE_IDEMPOTENT,
  protocol: "email-feedback",
  body: SubmitEmailFeedbackInput,
  output: SubmitEmailFeedbackResponseSchema,
});

export const getFeedbackAccess = rootContract("GET", {
  id: "getFeedbackAccess",
  group: "feedback",
  command: "feedback access",
  path: "/api/feedback/access",
  access: "user",
  effects: READ,
  output: Schema.Struct({ canModerate: Schema.Boolean }),
});

export const createFeedback = rootBodyContract("POST", {
  id: "createFeedback",
  group: "feedback",
  command: "feedback create",
  path: "/api/feedback",
  access: "user",
  effects: WRITE,
  body: CreateFeedback,
  output: FeedbackSchema,
});

export const voteFeedback = contract("POST", {
  id: "voteFeedback",
  group: "feedback",
  command: "feedback vote",
  path: "/api/feedback/:id/vote",
  access: "user",
  effects: WRITE,
  params: idParams,
  output: ApiOkSchema,
});

export const unvoteFeedback = contract("DELETE", {
  id: "unvoteFeedback",
  group: "feedback",
  command: "feedback unvote",
  path: "/api/feedback/:id/vote",
  access: "user",
  effects: DELETE,
  params: idParams,
  output: ApiOkSchema,
});

export const feedbackStatus = bodyContract("PATCH", {
  id: "feedbackStatus",
  group: "feedback",
  command: "feedback status",
  path: "/api/feedback/:id",
  access: "systemAdmin",
  effects: WRITE,
  params: idParams,
  body: Schema.Struct({
    status: Schema.Literals(["open", "planned", "in_progress", "done", "declined"]),
  }),
  output: ApiOkSchema,
});

export const commentFeedback = bodyContract("POST", {
  id: "commentFeedback",
  group: "feedback",
  command: "feedback comment",
  path: "/api/feedback/:id/comments",
  access: "user",
  effects: WRITE,
  params: idParams,
  body: Schema.Struct({
    body: Schema.String.pipe(
      Schema.check(Schema.isMinLength(1)),
      Schema.check(Schema.isMaxLength(10000)),
    ),
  }),
  output: FeedbackCommentSchema,
});

export const submitFeedbackReport = rootBodyContract("POST", {
  id: "submitFeedbackReport",
  group: "feedback",
  command: "feedback report",
  path: "/api/feedback/reports",
  access: "user",
  effects: WRITE,
  body: SubmitFeedbackReportInput,
  output: FeedbackReportSchema,
});

export const upsertFeedbackRating = rootBodyContract("POST", {
  id: "upsertFeedbackRating",
  group: "feedback",
  command: "feedback rate",
  path: "/api/feedback/ratings",
  access: "user",
  effects: WRITE_IDEMPOTENT,
  body: UpsertFeedbackRatingInput,
  output: FeedbackRatingSchema,
});

export const feedbackPublicContracts = [
  listFeedback,
  listFeedbackComments,
  getEmailFeedbackSession,
  submitEmailFeedback,
] as const;
export const feedbackPublicGroup = publicGroup("feedbackPublic", feedbackPublicContracts);

export const feedbackContracts = [
  getFeedbackAccess,
  createFeedback,
  voteFeedback,
  unvoteFeedback,
  feedbackStatus,
  commentFeedback,
  submitFeedbackReport,
  upsertFeedbackRating,
] as const;
export const feedbackGroup = signedInGroup("feedback", feedbackContracts);
