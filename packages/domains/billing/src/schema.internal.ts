// Server-only internal billing tables (webhooks, purchases, disputes).
// Never import this module from browser-safe /api contracts.
import { index, integer, table, text } from "@tx-agent-kit/runtime/schema";

export const webhookEvents = table("billing_webhook_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const creditPurchases = table(
  "credit_purchases",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    paymentIntentId: text("payment_intent_id").notNull().unique(),
    credits: integer("credits").notNull(),
    amountCents: integer("amount_cents").notNull(),
    refundedCents: integer("refunded_cents").notNull().default(0),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("credit_purchase_tenant_time_idx").on(t.tenantId, t.createdAt),
  ],
);

export const billingDisputes = table(
  "billing_disputes",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    status: text("status").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("billing_dispute_tenant_idx").on(t.tenantId)],
);

export const internalControlTables = {
  webhookEvents,
  creditPurchases,
  billingDisputes,
};
