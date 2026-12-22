import {
  EmailFeedbackSessionQuerySchema,
  EmailFeedbackSessionResponseSchema,
  Feedback,
  FeedbackComment,
  FeedbackListQuery,
  FeedbackService,
  SubmitEmailFeedbackInput,
  SubmitEmailFeedbackResponseSchema,
} from "@tx-agent-kit/feedback";
import { Effect, Schema } from "effect";
import { inControl } from "../context";
import {
  getEmailFeedbackSessionByToken,
  submitEmailFeedbackByToken,
} from "../feedback-hub";
import { op } from "../operation";
import { ID, ListParams, toListQueryInput } from "./shared";

export const feedbackPublicOperations = {
  listFeedback: op(
    "listFeedback",
    "feedback list",
    "GET",
    "/api/feedback",
    ListParams,
    Schema.Array(Feedback),
    (c, i) =>
      inControl(
        c.env,
        FeedbackService.use((s) =>
          toListQueryInput(i, FeedbackListQuery).pipe(
            Effect.flatMap((query) => s.listPage(query)),
            Effect.map((page) => [...page.items]),
          ),
        ),
        FeedbackService.Live,
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      public: true,
      group: "feedbackPublic",
    },
  ),
  listFeedbackComments: op(
    "listFeedbackComments",
    "feedback comments",
    "GET",
    "/api/feedback/:id/comments",
    Schema.Struct({ id: ID }),
    Schema.Array(FeedbackComment),
    (c, i) =>
      inControl(
        c.env,
        FeedbackService.use((s) => s.comments(i.id)),
        FeedbackService.Live,
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      public: true,
      group: "feedbackPublic",
    },
  ),
  getEmailFeedbackSession: op(
    "getEmailFeedbackSession",
    "feedback email-session",
    "GET",
    "/v1/email/feedback",
    EmailFeedbackSessionQuerySchema,
    EmailFeedbackSessionResponseSchema,
    (c, i) => getEmailFeedbackSessionByToken(c.env, i.token),
    {
      protocol: "email-feedback",
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      public: true,
      group: "feedbackPublic",
    },
  ),
  submitEmailFeedback: op(
    "submitEmailFeedback",
    "feedback email-submit",
    "POST",
    "/v1/email/feedback",
    SubmitEmailFeedbackInput,
    SubmitEmailFeedbackResponseSchema,
    (c, i) => submitEmailFeedbackByToken(c.env, i),
    {
      protocol: "email-feedback",
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      public: true,
      group: "feedbackPublic",
    },
  ),
};
