// Test-only row builders backed by @tx-agent-kit/testing.
import { makeTableFactory } from "@tx-agent-kit/testing";
import {
  feedbackComments,
  feedbackRatings,
  feedbackReports,
  feedbackRequests,
  feedbackVotes,
} from "./schema";
import {
  feedbackCancellationDetails,
  feedbackEmailResponses,
  feedbackTriageStates,
} from "./schema.internal";

export const feedbackRequestsFactory = makeTableFactory(feedbackRequests, {
  required: ["userId"],
});

export const feedbackVotesFactory = makeTableFactory(feedbackVotes, {
  required: ["requestId", "userId"],
});

export const feedbackCommentsFactory = makeTableFactory(feedbackComments, {
  required: ["requestId", "userId"],
});

export const feedbackReportsFactory = makeTableFactory(feedbackReports, {
  defaults: () => ({
    category: "feedback" as const,
    message: "Example in-app feedback report",
    status: "new" as const,
  }),
});

export const feedbackRatingsFactory = makeTableFactory(feedbackRatings, {
  required: ["userId"],
  defaults: () => ({
    surface: "feature",
    targetKey: "default",
    rating: 5,
  }),
});

export const feedbackEmailResponsesFactory = makeTableFactory(
  feedbackEmailResponses,
  {
    required: ["userId"],
    defaults: () => ({
      source: "trial_exit" as const,
      reason: "other",
    }),
  },
);

export const feedbackCancellationDetailsFactory = makeTableFactory(
  feedbackCancellationDetails,
  {
    required: ["stripeSubscriptionId", "organizationId"],
  },
);

export const feedbackTriageStatesFactory = makeTableFactory(
  feedbackTriageStates,
  {
    required: ["itemId"],
    defaults: () => ({
      source: "support_report" as const,
      status: "new" as const,
    }),
  },
);

export const createFeedbackRequestsFactory =
  feedbackRequestsFactory.buildInsert;
export const createFeedbackVotesFactory = feedbackVotesFactory.buildInsert;
export const createFeedbackCommentsFactory =
  feedbackCommentsFactory.buildInsert;
export const createFeedbackReportsFactory = feedbackReportsFactory.buildInsert;
export const createFeedbackRatingsFactory = feedbackRatingsFactory.buildInsert;
export const createFeedbackEmailResponsesFactory =
  feedbackEmailResponsesFactory.buildInsert;
export const createFeedbackCancellationDetailsFactory =
  feedbackCancellationDetailsFactory.buildInsert;
export const createFeedbackTriageStatesFactory =
  feedbackTriageStatesFactory.buildInsert;

export const testFactories = {
  feedback_requests: createFeedbackRequestsFactory,
  feedback_votes: createFeedbackVotesFactory,
  feedback_comments: createFeedbackCommentsFactory,
  feedback_reports: createFeedbackReportsFactory,
  feedback_ratings: createFeedbackRatingsFactory,
  feedback_email_responses: createFeedbackEmailResponsesFactory,
  feedback_cancellation_details: createFeedbackCancellationDetailsFactory,
  feedback_triage_states: createFeedbackTriageStatesFactory,
};
