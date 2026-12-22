import { ControlDatabase, type DatabaseClient } from "@tx-agent-kit/runtime";
import { offlineDatabase } from "@tx-agent-kit/runtime/testing";
import { Effect, Layer } from "effect";
import type Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import {
  BillingPreferencePublicSchema,
  SubscriptionPublicSchema,
} from "./api";
import {
  createBillingPreferencesFactory,
  createSubscriptionsFactory,
  stripePaymentsTest,
} from "./testing";
import { Billing, BillingConfiguration, billingCapabilities } from "./service";

function makeSubscriptionSelectStub(
  rows: ReadonlyArray<{
    readonly tenantId: string;
    readonly stripeCustomerId: string;
    readonly stripeSubscriptionId: string | null;
    readonly status: string;
    readonly priceId: string | null;
    readonly updatedAt: number;
  }>,
): DatabaseClient {
  // Billing only reads through select(); nothing here may reach Postgres.
  return Object.assign(offlineDatabase().client, {
    select: () => ({
      from: () => ({
        where: () => Promise.resolve([...rows]),
      }),
    }),
  });
}

describe("billingCapabilities", () => {
  it("keeps an existing customer portal available without a checkout price", () => {
    expect(billingCapabilities({ secret: "test" }, "customer")).toMatchObject({
      checkoutAvailable: false,
      portalAvailable: true,
    });
  });

  it("reports unconfigured billing and no-customer portal truthfully", () => {
    expect(billingCapabilities({})).toMatchObject({
      checkoutAvailable: false,
      portalAvailable: false,
      message: expect.stringContaining("not configured"),
    });
    expect(
      billingCapabilities({ secret: "test", priceId: "price" }),
    ).toMatchObject({ checkoutAvailable: true, portalAvailable: false });
  });
});

describe("Billing service port and schema projections", () => {
  it("omits sensitive fields from public billing schemas", () => {
    expect("clientSecret" in BillingPreferencePublicSchema.fields).toBe(false);
    expect("pendingPaymentIntentId" in BillingPreferencePublicSchema.fields).toBe(
      false,
    );
    expect("stripeCustomerId" in SubscriptionPublicSchema.fields).toBe(false);
    expect("stripeSubscriptionId" in SubscriptionPublicSchema.fields).toBe(
      false,
    );

    const sub = createSubscriptionsFactory({
      tenantId: "org-1",
      stripeCustomerId: "cus_1",
    });
    expect(sub.stripeSubscriptionId).toBeNull();
    expect(sub.priceId).toBeNull();

    const pref = createBillingPreferencesFactory({ tenantId: "org-1" });
    expect(pref.pendingPaymentIntentId).toBeNull();
  });

  it("uses ControlDatabase and delegates Stripe invoice history through StripePayments port", async () => {
    const listInvoices = vi.fn(() =>
      Effect.succeed([
        {
          id: "in_123",
          status: "paid",
          amount_paid: 2500,
          currency: "usd",
          hosted_invoice_url: "https://stripe.test/in_123",
          created: 1700000000,
        },
      ]),
    );
    const createPortalSession = vi.fn(
      (params: Stripe.BillingPortal.SessionCreateParams) =>
        Effect.succeed({
          url: `https://billing.stripe.test/portal?return=${encodeURIComponent(params.return_url ?? "")}`,
        }),
    );
    const fakeDb = makeSubscriptionSelectStub([
      {
        tenantId: "org-1",
        stripeCustomerId: "cus_123",
        stripeSubscriptionId: "sub_123",
        status: "canceled",
        priceId: "price_1",
        updatedAt: 100,
      },
    ]);

    const createCheckoutSession = vi.fn(() =>
      Effect.succeed({
        url: "https://checkout.stripe.test/session",
      }),
    );
    const layer = Billing.Live.pipe(
      Layer.provide(Layer.succeed(ControlDatabase, { client: fakeDb })),
      Layer.provide(
        Layer.succeed(BillingConfiguration, {
          ENVIRONMENT: "prod",
          APP_URL: "https://app.test",
          STRIPE_SECRET_KEY: "sk_test_fake",
          STRIPE_PRICE_ID: "price_1",
        }),
      ),
      Layer.provide(
        stripePaymentsTest({
          createPortalSession,
          createCheckoutSession,
          listInvoices,
        }),
      ),
    );

    const invoices = await Effect.runPromise(
      Billing.use((s) => s.history("org-1")).pipe(Effect.provide(layer)),
    );
    expect(listInvoices).toHaveBeenCalledWith({
      customer: "cus_123",
      limit: 100,
    });
    expect(invoices).toEqual([
      {
        id: "in_123",
        status: "paid",
        amount: 2500,
        currency: "usd",
        url: "https://stripe.test/in_123",
        createdAt: 1700000000000,
      },
    ]);

    await Effect.runPromise(
      Billing.use((s) => s.checkout("org-1", "portal")).pipe(
        Effect.provide(layer),
      ),
    );
    expect(createPortalSession).toHaveBeenCalledWith({
      customer: "cus_123",
      return_url: "https://app.test/billing?org=org-1",
    });

    await Effect.runPromise(
      Billing.use((s) => s.checkout("org-1", "checkout")).pipe(
        Effect.provide(layer),
      ),
    );
    expect(createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({
        success_url: "https://app.test/billing?org=org-1&checkout=success",
        cancel_url: "https://app.test/billing?org=org-1",
      }),
    );
  });

  it("marks the payment of a Checkout top-up as a credit purchase", async () => {
    const createCheckoutSession = vi.fn(
      (_input: Stripe.Checkout.SessionCreateParams) =>
        Effect.succeed({ url: "https://checkout.stripe.test/session" }),
    );
    const layer = Billing.Live.pipe(
      Layer.provide(
        Layer.succeed(ControlDatabase, {
          client: makeSubscriptionSelectStub([
            {
              tenantId: "org-1",
              stripeCustomerId: "cus_123",
              stripeSubscriptionId: null,
              status: "incomplete",
              priceId: null,
              updatedAt: 0,
            },
          ]),
        }),
      ),
      Layer.provide(
        Layer.succeed(BillingConfiguration, {
          ENVIRONMENT: "prod",
          APP_URL: "https://app.test",
          STRIPE_SECRET_KEY: "sk_test_fake",
          STRIPE_TOPUP_PRICE_ID: "price_topup",
          STRIPE_TOPUP_CREDITS: "100",
        }),
      ),
      Layer.provide(stripePaymentsTest({ createCheckoutSession })),
    );
    await Effect.runPromise(
      Billing.use((s) => s.checkout("org-1", "topup")).pipe(
        Effect.provide(layer),
      ),
    );
    // Refunds and disputes name this payment, not the Checkout session.
    expect(createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({
        payment_intent_data: {
          metadata: { kind: "credits", tenantId: "org-1", credits: "100" },
          setup_future_usage: "off_session",
        },
      }),
    );
  });
});
