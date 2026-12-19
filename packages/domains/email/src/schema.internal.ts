// Server-only internal email tables (campaign enrollments).
// Never import this module from browser-safe /api contracts.
import {
  index,
  integer,
  table,
  text,
  uniqueIndex,
} from "@tx-agent-kit/runtime/schema";

export const enrollments = table(
  "email_enrollments",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    campaignId: text("campaign_id").notNull(),
    recipient: text("recipient").notNull(),
    step: integer("step").notNull().default(0),
    nextStepAt: integer("next_step_at").notNull(),
    completedAt: integer("completed_at"),
  },
  (t) => [
    uniqueIndex("enrollment_unique_idx").on(
      t.tenantId,
      t.campaignId,
      t.recipient,
    ),
    index("enrollment_due_idx").on(t.tenantId, t.completedAt, t.nextStepAt),
  ],
);

export const internalTenantTables = { enrollments };
