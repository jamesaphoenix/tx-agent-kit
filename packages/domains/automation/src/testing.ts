// Test-only row builders backed by @tx-agent-kit/testing.
import { makeTableFactory } from "@tx-agent-kit/testing";
import { automationRuns, automations } from "./schema";

export const automationsFactory = makeTableFactory(automations, {
  required: ["tenantId"],
  defaults: (seq) => ({
    name: `Test automation ${seq}`,
    action: "notification" as const,
    intervalMs: 60000,
    nextRunAt: Date.now() + 60000,
    createdAt: Date.now(),
  }),
});

export const automationRunsFactory = makeTableFactory(automationRuns, {
  required: ["tenantId", "automationId"],
});

export const createAutomationsFactory = automationsFactory.buildInsert;
export const createAutomationRunsFactory = automationRunsFactory.buildInsert;

export const testFactories = {
  automations: createAutomationsFactory,
  automation_runs: createAutomationRunsFactory,
};
