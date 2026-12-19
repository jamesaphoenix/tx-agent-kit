// Test-only row builders backed by @tx-agent-kit/testing.
import { makeTableFactory } from "@tx-agent-kit/testing";
import { nativeJobs } from "./schema";

export const nativeJobsFactory = makeTableFactory(nativeJobs, {
  required: ["tenantId"],
  defaults: () => ({
    target: "rendering" as const,
    status: "requested" as const,
    input: {},
    credits: 1,
    deadlineAt: Date.now() + 60000,
    createdAt: Date.now(),
  }),
});

export const createNativeJobsFactory = nativeJobsFactory.buildInsert;

export const testFactories = {
  native_jobs: createNativeJobsFactory,
};
