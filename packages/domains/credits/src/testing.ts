// Test-only row builders backed by @tx-agent-kit/testing.
import { makeTableFactory } from "@tx-agent-kit/testing";
import {
  budgetRequests,
  creditAccounts,
  creditLedger,
  creditReservations,
  jobBudgets,
  meteredActions,
  usageRecords,
} from "./schema";
import { budgetFundings, creditReversals } from "./schema.internal";

export const creditAccountsFactory = makeTableFactory(creditAccounts, {
  required: ["tenantId"],
});

export const creditLedgerFactory = makeTableFactory(creditLedger, {
  required: ["tenantId"],
  defaults: ({ unique }) => ({
    reference: `ref-${unique}`,
    amount: 1,
    kind: "grant" as const,
  }),
});

export const creditReservationsFactory = makeTableFactory(creditReservations, {
  required: ["tenantId"],
  defaults: () => ({
    amount: 1,
    expiresAt: Date.now() + 86400000,
    createdAt: Date.now(),
  }),
});

export const usageRecordsFactory = makeTableFactory(usageRecords, {
  required: ["tenantId", "reservationId"],
  defaults: () => ({ amount: 1 }),
});

export const creditReversalsFactory = makeTableFactory(creditReversals, {
  required: ["tenantId"],
  defaults: () => ({ entitlement: 1, debited: 1 }),
});

export const jobBudgetsFactory = makeTableFactory(jobBudgets, {
  required: ["tenantId", "jobId"],
  defaults: () => ({
    limitCredits: 1,
    policy: {
      id: "standard-v1",
      creditsPerUsd: "1000",
      markupBasisPoints: 12000,
    },
    deadlineAt: Date.now() + 60000,
    createdAt: Date.now(),
  }),
});

export const budgetFundingsFactory = makeTableFactory(budgetFundings, {
  required: ["tenantId", "reservationId", "jobId"],
  defaults: () => ({ amount: 1 }),
});

export const meteredActionsFactory = makeTableFactory(meteredActions, {
  required: ["tenantId", "jobId", "actionId"],
  defaults: () => ({
    maxCredits: 1,
    state: "reserved" as const,
    claimToken: crypto.randomUUID(),
    createdAt: Date.now(),
  }),
});

export const budgetRequestsFactory = makeTableFactory(budgetRequests, {
  required: ["tenantId", "jobId"],
  defaults: () => ({
    expectedRevision: 1,
    requestedBudgetCredits: 1,
  }),
});

export const createCreditAccountsFactory = creditAccountsFactory.buildInsert;
export const createCreditLedgerFactory = creditLedgerFactory.buildInsert;
export const createCreditReservationsFactory =
  creditReservationsFactory.buildInsert;
export const createUsageRecordsFactory = usageRecordsFactory.buildInsert;
export const createCreditReversalsFactory = creditReversalsFactory.buildInsert;
export const createJobBudgetsFactory = jobBudgetsFactory.buildInsert;
export const createBudgetFundingsFactory = budgetFundingsFactory.buildInsert;
export const createMeteredActionsFactory = meteredActionsFactory.buildInsert;
export const createBudgetRequestsFactory = budgetRequestsFactory.buildInsert;

export const testFactories = {
  credit_accounts: createCreditAccountsFactory,
  credit_ledger: createCreditLedgerFactory,
  credit_reservations: createCreditReservationsFactory,
  usage_records: createUsageRecordsFactory,
  credit_reversals: createCreditReversalsFactory,
  job_budgets: createJobBudgetsFactory,
  budget_fundings: createBudgetFundingsFactory,
  metered_actions: createMeteredActionsFactory,
  budget_requests: createBudgetRequestsFactory,
};
