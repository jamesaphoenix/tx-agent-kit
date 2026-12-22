import { operationsById } from "@tx-agent-kit/application";
import { EdgeApi } from "@tx-agent-kit/application/api";
import { HttpApiBuilder } from "effect/http-api";
import { runAuthed, runPublic } from "./run-operation";

export const feedbackPublicHandlers = HttpApiBuilder.group(
  EdgeApi,
  "feedbackPublic",
  (handlers) =>
    handlers
      .handle("listFeedback", (req) =>
        runPublic(operationsById.listFeedback, req.query),
      )
      .handle("listFeedbackComments", (req) =>
        runPublic(operationsById.listFeedbackComments, { ...req.params, ...req.query }),
      )
      .handle("getEmailFeedbackSession", (req) =>
        runPublic(operationsById.getEmailFeedbackSession, { ...req.query }),
      )
      .handle("submitEmailFeedback", (req) =>
        runPublic(operationsById.submitEmailFeedback, { ...req.payload }),
      ),
);

export const feedbackHandlers = HttpApiBuilder.group(
  EdgeApi,
  "feedback",
  (handlers) =>
    handlers
      .handle("getFeedbackAccess", () =>
        runAuthed(operationsById.getFeedbackAccess, {}),
      )
      .handle("createFeedback", (req) =>
        runAuthed(operationsById.createFeedback, { ...req.payload }),
      )
      .handle("voteFeedback", (req) =>
        runAuthed(operationsById.voteFeedback, { ...req.params }),
      )
      .handle("unvoteFeedback", (req) =>
        runAuthed(operationsById.unvoteFeedback, { ...req.params }),
      )
      .handle("feedbackStatus", (req) =>
        runAuthed(operationsById.feedbackStatus, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("commentFeedback", (req) =>
        runAuthed(operationsById.commentFeedback, {
          ...req.params,
          ...req.payload,
        }),
      )
      .handle("submitFeedbackReport", (req) =>
        runAuthed(operationsById.submitFeedbackReport, { ...req.payload }),
      )
      .handle("upsertFeedbackRating", (req) =>
        runAuthed(operationsById.upsertFeedbackRating, { ...req.payload }),
      ),
);
