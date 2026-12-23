// Test-only row builders backed by @tx-agent-kit/testing, and a Stripe double.
import { makeTableFactory } from "@tx-agent-kit/testing";
import { Effect, Layer } from "effect";
import { StripePayments } from "./payments";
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

const unplanned = (call: string) => () => Effect.die(`Unplanned Stripe call: ${call}`);

/** A Stripe double. A call the test did not plan for stops the test. */
export const stripePaymentsTest = (calls: Partial<typeof StripePayments.Service>) =>
  Layer.succeed(StripePayments, {
    price: unplanned("price"),
    customer: unplanned("customer"),
    savedPaymentMethod: unplanned("savedPaymentMethod"),
    intent: unplanned("intent"),
    createIntent: unplanned("createIntent"),
    confirmIntent: unplanned("confirmIntent"),
    cancelIntent: unplanned("cancelIntent"),
    createCustomer: unplanned("createCustomer"),
    createPortalSession: unplanned("createPortalSession"),
    createCheckoutSession: unplanned("createCheckoutSession"),
    listInvoices: unplanned("listInvoices"),
    ...calls,
  });
