import {
  CreateFeedback,
  Feedback,
  FeedbackComment,
  FeedbackHubService,
  FeedbackRatingSchema,
  FeedbackReportSchema,
  FeedbackService,
  SubmitFeedbackReportInput,
  UpsertFeedbackRatingInput,
} from "@tx-agent-kit/feedback";
import { Effect, Schema } from "effect";
import { inControl } from "../context";
import { op } from "../operation";
import { Empty, ID, Ok, signedIn, systemAdmin } from "./shared";

export const feedbackOperations = {
  getFeedbackAccess: op(
    "getFeedbackAccess",
    "feedback access",
    "GET",
    "/api/feedback/access",
    Empty,
    Schema.Struct({ canModerate: Schema.Boolean }),
    signedIn((c) =>
      systemAdmin(c).pipe(
        Effect.as({ canModerate: true }),
        Effect.catch((error) =>
          error.code === "forbidden"
            ? Effect.succeed({ canModerate: false })
            : Effect.fail(error),
        ),
      ),
    ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      group: "feedback",
    },
  ),
  createFeedback: op(
    "createFeedback",
    "feedback create",
    "POST",
    "/api/feedback",
    CreateFeedback,
    Feedback,
    signedIn((c, i) =>
      inControl(
        c.env,
        FeedbackService.use((s) => s.create(c.actor.userId, i)),
        FeedbackService.Live,
      ),
    ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      group: "feedback",
    },
  ),
  voteFeedback: op(
    "voteFeedback",
    "feedback vote",
    "POST",
    "/api/feedback/:id/vote",
    Schema.Struct({ id: ID }),
    Ok,
    signedIn((c, i) =>
      inControl(
        c.env,
        FeedbackService.use((s) => s.vote(c.actor.userId, i.id)),
        FeedbackService.Live,
      ),
    ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      group: "feedback",
    },
  ),
  unvoteFeedback: op(
    "unvoteFeedback",
    "feedback unvote",
    "DELETE",
    "/api/feedback/:id/vote",
    Schema.Struct({ id: ID }),
    Ok,
    signedIn((c, i) =>
      inControl(
        c.env,
        FeedbackService.use((s) => s.unvote(c.actor.userId, i.id)),
        FeedbackService.Live,
      ),
    ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: true,
        idempotent: true,
      },
      group: "feedback",
    },
  ),
  feedbackStatus: op(
    "feedbackStatus",
    "feedback status",
    "PATCH",
    "/api/feedback/:id",
    Schema.Struct({
      id: ID,
      status: Schema.Literals([
        "open",
        "planned",
        "in_progress",
        "done",
        "declined",
      ]),
    }),
    Ok,
    signedIn((c, i) =>
      systemAdmin(c).pipe(
        Effect.andThen(
          inControl(
            c.env,
            FeedbackService.use((s) => s.setStatus(i.id, i.status)),
            FeedbackService.Live,
          ),
        ),
      ),
    ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      access: "systemAdmin",
      group: "feedback",
    },
  ),
  commentFeedback: op(
    "commentFeedback",
    "feedback comment",
    "POST",
    "/api/feedback/:id/comments",
    Schema.Struct({
      id: ID,
      body: Schema.String.pipe(
        Schema.check(Schema.isMinLength(1)),
        Schema.check(Schema.isMaxLength(10000)),
      ),
    }),
    FeedbackComment,
    signedIn((c, i) =>
      inControl(
        c.env,
        FeedbackService.use((s) => s.comment(c.actor.userId, i.id, i.body)),
        FeedbackService.Live,
      ),
    ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      group: "feedback",
    },
  ),
  submitFeedbackReport: op(
    "submitFeedbackReport",
    "feedback report",
    "POST",
    "/api/feedback/reports",
    SubmitFeedbackReportInput,
    FeedbackReportSchema,
    signedIn((c, i) =>
      inControl(
        c.env,
        FeedbackHubService.use((s) => s.submitReport(c.actor.userId, i)),
        FeedbackHubService.Live,
      ),
    ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      group: "feedback",
    },
  ),
  upsertFeedbackRating: op(
    "upsertFeedbackRating",
    "feedback rate",
    "POST",
    "/api/feedback/ratings",
    UpsertFeedbackRatingInput,
    FeedbackRatingSchema,
    signedIn((c, i) =>
      inControl(
        c.env,
        FeedbackHubService.use((s) => s.upsertRating(c.actor.userId, i)),
        FeedbackHubService.Live,
      ),
    ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      group: "feedback",
    },
  ),
};
