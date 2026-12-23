import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  json,
  primaryKey,
  tenantTable,
  text,
  uniqueIndex,
} from "@tx-agent-kit/runtime/schema";

export const creditAccounts = tenantTable(
  "credit_accounts",
  {
    tenantId: text("tenant_id").primaryKey(),
    balance: integer("balance").notNull().default(0),
    frozen: boolean("frozen").notNull().default(false),
    spendCap: integer("spend_cap"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [check("credit_balance_nonnegative", sql`${t.balance} >= 0`)],
);

export const creditLedger = tenantTable(
  "credit_ledger",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => creditAccounts.tenantId),
    reference: text("reference").notNull(),
    amount: integer("amount").notNull(),
    kind: text("kind", {
      enum: ["grant", "reserve", "settle", "release", "refund"],
    }).notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("ledger_tenant_reference_idx").on(t.tenantId, t.reference),
    index("ledger_tenant_time_idx").on(t.tenantId, t.createdAt),
  ],
);

export const creditReservations = tenantTable(
  "credit_reservations",
  {
    id: text("id").notNull(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => creditAccounts.tenantId),
    amount: integer("amount").notNull(),
    operation: text("operation").notNull(),
    state: text("state", { enum: ["held", "committed", "released"] })
      .notNull()
      .default("held"),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("reservation_tenant_expiry_idx").on(t.tenantId, t.state, t.expiresAt),
    index("reservation_expiry_idx").on(t.state, t.expiresAt),
    check("reservation_amount_positive", sql`${t.amount} > 0`),
  ],
);

export const usageRecords = tenantTable(
  "usage_records",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    reservationId: text("reservation_id").notNull(),
    operation: text("operation").notNull(),
    amount: integer("amount").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("usage_tenant_reservation_idx").on(t.tenantId, t.reservationId),
    index("usage_tenant_time_idx").on(t.tenantId, t.createdAt),
    check("usage_amount_nonnegative", sql`${t.amount} >= 0`),
  ],
);

export const jobBudgets = tenantTable(
  "job_budgets",
  {
    tenantId: text("tenant_id").notNull(),
    jobId: text("job_id").notNull(),
    limitCredits: integer("limit_credits").notNull(),
    spentCredits: integer("spent_credits").notNull().default(0),
    allocatedCredits: integer("allocated_credits").notNull().default(0),
    revision: integer("revision").notNull().default(0),
    status: text("status", {
      enum: ["active", "awaiting_approval", "reconciliation", "closed"],
    })
      .notNull()
      .default("active"),
    policy: json("policy")
      .$type<import("./cost").PricingPolicy>()
      .notNull(),
    deadlineAt: integer("deadline_at").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.jobId] }),
    check(
      "budget_bounds",
      sql`${t.limitCredits} > 0 AND ${t.spentCredits} >= 0 AND ${t.allocatedCredits} >= 0 AND ${t.spentCredits} + ${t.allocatedCredits} <= ${t.limitCredits}`,
    ),
  ],
);

export const budgetRequests = tenantTable(
  "budget_requests",
  {
    tenantId: text("tenant_id").notNull(),
    id: text("id").notNull(),
    jobId: text("job_id").notNull(),
    expectedRevision: integer("expected_revision").notNull(),
    requestedBudgetCredits: integer("requested_budget_credits").notNull(),
    status: text("status", { enum: ["pending", "approved", "rejected"] })
      .notNull()
      .default("pending"),
    approvedBudgetCredits: integer("approved_budget_credits"),
    decidedBy: text("decided_by"),
    createdAt: integer("created_at").notNull(),
    decidedAt: integer("decided_at"),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("budget_request_job_idx").on(t.tenantId, t.jobId, t.createdAt),
  ],
);

export const meteredActions = tenantTable(
  "metered_actions",
  {
    tenantId: text("tenant_id").notNull(),
    jobId: text("job_id").notNull(),
    actionId: text("action_id").notNull(),
    operation: text("operation").notNull(),
    maxCredits: integer("max_credits").notNull(),
    state: text("state", {
      enum: ["reserved", "started", "recorded", "uncertain", "released"],
    }).notNull(),
    claimToken: text("claim_token").notNull(),
    actualCredits: integer("actual_credits"),
    reconciledBy: text("reconciled_by"),
    providerReference: text("provider_reference"),
    providerCostUsd: text("provider_cost_usd"),
    result: json("result").$type<
      import("effect").Schema.JsonObject
    >(),
    createdAt: integer("created_at").notNull(),
    completedAt: integer("completed_at"),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.jobId, t.actionId] }),
    check(
      "action_bounds",
      sql`${t.maxCredits} > 0 AND (${t.actualCredits} IS NULL OR (${t.actualCredits} >= 0 AND ${t.actualCredits} <= ${t.maxCredits}))`,
    ),
  ],
);

export const tenantTables = {
  creditAccounts,
  creditLedger,
  creditReservations,
  usageRecords,
  jobBudgets,
  budgetRequests,
  meteredActions,
};
