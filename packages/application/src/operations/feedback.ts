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
import { actor, Empty, ID, Ok, systemAdmin } from "./shared";

export const feedbackOperations = [
  op(
    "getFeedbackAccess",
    "feedback access",
    "GET",
    "/api/feedback/access",
    Empty,
    Schema.Struct({ canModerate: Schema.Boolean }),
    (c) =>
      systemAdmin(c).pipe(
        Effect.as({ canModerate: true }),
        Effect.catch((error) =>
          error.code === "forbidden"
            ? Effect.succeed({ canModerate: false })
            : Effect.fail(error),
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
  op(
    "createFeedback",
    "feedback create",
    "POST",
    "/api/feedback",
    CreateFeedback,
    Feedback,
    (c, i) =>
      inControl(
        c.env,
        FeedbackService.use((s) => s.create(actor(c).userId, i)),
        FeedbackService.Live,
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
  op(
    "voteFeedback",
    "feedback vote",
    "POST",
    "/api/feedback/:id/vote",
    Schema.Struct({ id: ID }),
    Ok,
    (c, i) =>
      inControl(
        c.env,
        FeedbackService.use((s) => s.vote(actor(c).userId, i.id)),
        FeedbackService.Live,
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
  op(
    "unvoteFeedback",
    "feedback unvote",
    "DELETE",
    "/api/feedback/:id/vote",
    Schema.Struct({ id: ID }),
    Ok,
    (c, i) =>
      inControl(
        c.env,
        FeedbackService.use((s) => s.unvote(actor(c).userId, i.id)),
        FeedbackService.Live,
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
  op(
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
    (c, i) =>
      systemAdmin(c).pipe(
        Effect.andThen(
          inControl(
            c.env,
            FeedbackService.use((s) => s.setStatus(i.id, i.status)),
            FeedbackService.Live,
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
  op(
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
    (c, i) =>
      inControl(
        c.env,
        FeedbackService.use((s) => s.comment(actor(c).userId, i.id, i.body)),
        FeedbackService.Live,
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
  op(
    "submitFeedbackReport",
    "feedback report",
    "POST",
    "/api/feedback/reports",
    SubmitFeedbackReportInput,
    FeedbackReportSchema,
    (c, i) =>
      inControl(
        c.env,
        FeedbackHubService.use((s) => s.submitReport(actor(c).userId, i)),
        FeedbackHubService.Live,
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
  op(
    "upsertFeedbackRating",
    "feedback rate",
    "POST",
    "/api/feedback/ratings",
    UpsertFeedbackRatingInput,
    FeedbackRatingSchema,
    (c, i) =>
      inControl(
        c.env,
        FeedbackHubService.use((s) => s.upsertRating(actor(c).userId, i)),
        FeedbackHubService.Live,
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
];
