// Test-only row builders backed by @tx-agent-kit/testing.
import { makeTableFactory } from "@tx-agent-kit/testing";
import { billingPreferences, subscriptions } from "./schema";
import {
  billingDisputes,
  creditPurchases,
  webhookEvents,
} from "./schema.internal";

export const subscriptionsFactory = makeTableFactory(subscriptions, {
  required: ["tenantId", "stripeCustomerId"],
});

export const webhookEventsFactory = makeTableFactory(webhookEvents);

export const billingPreferencesFactory = makeTableFactory(billingPreferences, {
  required: ["tenantId"],
});

export const creditPurchasesFactory = makeTableFactory(creditPurchases, {
  required: ["tenantId", "paymentIntentId"],
  defaults: () => ({ credits: 1, amountCents: 100 }),
});

export const billingDisputesFactory = makeTableFactory(billingDisputes, {
  required: ["tenantId"],
});

export const createSubscriptionsFactory = subscriptionsFactory.buildInsert;
export const createWebhookEventsFactory = webhookEventsFactory.buildInsert;
export const createBillingPreferencesFactory =
  billingPreferencesFactory.buildInsert;
export const createCreditPurchasesFactory = creditPurchasesFactory.buildInsert;
export const createBillingDisputesFactory = billingDisputesFactory.buildInsert;

export const testFactories = {
  subscriptions: createSubscriptionsFactory,
  billing_webhook_events: createWebhookEventsFactory,
  billing_preferences: createBillingPreferencesFactory,
  credit_purchases: createCreditPurchasesFactory,
  billing_disputes: createBillingDisputesFactory,
};
