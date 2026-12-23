import {
  boolean,
  index,
  integer,
  table,
  text,
} from "@tx-agent-kit/runtime/schema";

export const subscriptions = table("subscriptions", {
  tenantId: text("tenant_id").primaryKey(),
  stripeCustomerId: text("stripe_customer_id").notNull().unique(),
  stripeSubscriptionId: text("stripe_subscription_id"),
  status: text("status").notNull().default("inactive"),
  priceId: text("price_id"),
  updatedAt: integer("updated_at").notNull(),
});

export const billingPreferences = table(
  "billing_preferences",
  {
    tenantId: text("tenant_id").primaryKey(),
    enabled: boolean("enabled").notNull().default(false),
    threshold: integer("threshold").notNull().default(200),
    monthlyLimitCents: integer("monthly_limit_cents").notNull().default(10000),
    lastAttemptAt: integer("last_attempt_at").notNull().default(0),
    pendingPaymentIntentId: text("pending_payment_intent_id"),
    status: text("status").notNull().default("idle"),
    clientSecret: text("client_secret"),
  },
  (t) => [index("billing_preferences_enabled_idx").on(t.enabled)],
);

export const controlTables = { subscriptions, billingPreferences };
