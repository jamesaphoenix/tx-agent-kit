import type { EdgeTestState } from "@/testing";

type NativeBudgetState = EdgeTestState["nativeBudgets"][string];

/** A job that waits until an administrator raises its budget. */
export const waitingJob: EdgeTestState["nativeJobs"][number] = {
  id: "nj-1",
  tenantId: "org-1",
  target: "agent-runtime",
  kind: "research.report",
  input: { topic: "q4" },
  status: "awaiting_approval",
  credits: 500,
  billingMode: "metered",
  pricingPolicyId: "pol-1",
  checkpoint: null,
  deadlineAt: 1_780_000_000_000,
  result: null,
  createdAt: 1_700_000_000_000,
  completedAt: null,
};

export const waitingBudget: NativeBudgetState["budget"] = {
  tenantId: "org-1",
  jobId: "nj-1",
  limitCredits: 500,
  spentCredits: 450,
  allocatedCredits: 500,
  revision: 1,
  status: "awaiting_approval",
  policy: {
    id: "pol-1",
    creditsPerUsd: "1000",
    markupBasisPoints: 1500,
  },
  deadlineAt: 1_780_000_000_000,
  createdAt: 1_700_000_000_000,
};

export const budgetRequest: NativeBudgetState["requests"][number] = {
  tenantId: "org-1",
  id: "breq-1",
  jobId: "nj-1",
  expectedRevision: 1,
  requestedBudgetCredits: 1200,
  status: "pending",
  approvedBudgetCredits: null,
  decidedBy: null,
  createdAt: 1_700_000_090_000,
  decidedAt: null,
};
