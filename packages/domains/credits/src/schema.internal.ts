// Server-only internal credits tables (reversals, budget fundings).
// Never import this module from browser-safe /api contracts.
import {
  index,
  integer,
  primaryKey,
  tenantTable,
  text,
} from "@tx-agent-kit/runtime/schema";

export const creditReversals = tenantTable(
  "credit_reversals",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    purchaseReference: text("purchase_reference").notNull(),
    entitlement: integer("entitlement").notNull(),
    debited: integer("debited").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("reversal_purchase_idx").on(t.tenantId, t.purchaseReference)],
);

export const budgetFundings = tenantTable(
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

export const internalTenantTables = { creditReversals, budgetFundings };
