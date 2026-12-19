// Test-only row builders backed by @tx-agent-kit/testing.
import { makeTableFactory } from "@tx-agent-kit/testing";
import { feedbackComments, feedbackRequests, feedbackVotes } from "./schema";

export const feedbackRequestsFactory = makeTableFactory(feedbackRequests, {
  required: ["userId"],
});

export const feedbackVotesFactory = makeTableFactory(feedbackVotes, {
  required: ["requestId", "userId"],
});

export const feedbackCommentsFactory = makeTableFactory(feedbackComments, {
  required: ["requestId", "userId"],
});

export const createFeedbackRequestsFactory =
  feedbackRequestsFactory.buildInsert;
export const createFeedbackVotesFactory = feedbackVotesFactory.buildInsert;
export const createFeedbackCommentsFactory =
  feedbackCommentsFactory.buildInsert;

export const testFactories = {
  feedback_requests: createFeedbackRequestsFactory,
  feedback_votes: createFeedbackVotesFactory,
  feedback_comments: createFeedbackCommentsFactory,
};
