// Server-only internal credits tables (reversals, budget fundings, metered actions).
// Never import this module from browser-safe /api contracts.
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  table,
  text,
} from "@tx-agent-kit/runtime/schema";

export const creditReversals = table("credit_reversals", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  purchaseReference: text("purchase_reference").notNull(),
  entitlement: integer("entitlement").notNull(),
  debited: integer("debited").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const budgetFundings = table(
  "budget_fundings",
  {
    tenantId: text("tenant_id").notNull(),
    reservationId: text("reservation_id").notNull(),
    jobId: text("job_id").notNull(),
    amount: integer("amount").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.reservationId] }),
    index("funding_job_idx").on(t.tenantId, t.jobId),
  ],
);

export const meteredActions = table(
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
    result: text("result", { mode: "json" }).$type<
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

export const internalTenantTables = {
  creditReversals,
  budgetFundings,
  meteredActions,
};
