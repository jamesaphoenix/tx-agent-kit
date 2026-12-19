// Test-only row builders backed by @tx-agent-kit/testing.
import { makeTableFactory } from "@tx-agent-kit/testing";
import { features, votes } from "./schema";

export const featuresFactory = makeTableFactory(features, {
  required: ["tenantId", "userId"],
});

export const votesFactory = makeTableFactory(votes, {
  required: ["tenantId", "featureId", "userId"],
});

export const createFeaturesFactory = featuresFactory.buildInsert;
export const createVotesFactory = votesFactory.buildInsert;

export const testFactories = {
  feature_requests: createFeaturesFactory,
  feature_votes: createVotesFactory,
};
