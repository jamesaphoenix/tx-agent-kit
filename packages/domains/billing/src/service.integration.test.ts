import {
  connect,
  ControlDatabase,
  type DomainError,
} from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect, Layer } from "effect";
import type Stripe from "stripe";
import { expect, it, vi } from "vitest";
import { Billing, BillingConfiguration } from "./service";
import { stripePaymentsTest } from "./testing";

const openCheckout = (_input: Stripe.Checkout.SessionCreateParams) =>
  Effect.succeed({ url: "https://checkout.stripe.test/session" });

/** Billing on the real control database. Without `stripe`, all it can do there is open Checkout. */
const withBilling = <A>(
  use: (service: typeof Billing.Service) => Effect.Effect<A, DomainError>,
  stripe: Parameters<typeof stripePaymentsTest>[0] = {
    createCheckoutSession: openCheckout,
  },
) =>
  Effect.runPromise(
    Billing.use(use).pipe(
      Effect.provide(
        Billing.Live.pipe(
          Layer.provide(
            Layer.succeed(ControlDatabase, { client: connect(env.CONTROL_DB) }),
          ),
          Layer.provide(
            Layer.succeed(BillingConfiguration, {
              APP_URL: "https://app.test",
              STRIPE_SECRET_KEY: "sk_test_fake",
              STRIPE_PRICE_ID: "price_plan",
              STRIPE_TOPUP_PRICE_ID: "price_topup",
              STRIPE_TOPUP_CREDITS: "100",
            }),
          ),
          Layer.provide(stripePaymentsTest(stripe)),
        ),
      ),
    ),
  );

const subscriptionEvent = (
  tenantId: string,
  id: string,
  status: string,
  updatedAt: number,
) => ({
  tenantId,
  stripeCustomerId: `cus_${tenantId}`,
  stripeSubscriptionId: id,
  status,
  priceId: "price_plan",
  updatedAt,
});

it("shows invoices and opens the portal and Checkout for the customer Stripe knows", async () => {
  const tenantId = crypto.randomUUID();
  const customer = `cus_${tenantId}`;
  const page = `https://app.test/billing?org=${tenantId}`;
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
    (_input: Stripe.BillingPortal.SessionCreateParams) =>
      Effect.succeed({ url: "https://billing.stripe.test/portal" }),
  );
  const createCheckoutSession = vi.fn(openCheckout);
  await withBilling(
    (billing) =>
      Effect.gen(function* () {
        yield* billing.upsertSubscription(
          subscriptionEvent(tenantId, `sub_${tenantId}`, "canceled", 100),
        );
        expect(yield* billing.history(tenantId)).toEqual([
          {
            id: "in_123",
            status: "paid",
            amount: 2500,
            currency: "usd",
            url: "https://stripe.test/in_123",
            createdAt: 1700000000000,
          },
        ]);
        expect(yield* billing.checkout(tenantId, "portal")).toEqual({
          url: "https://billing.stripe.test/portal",
        });
        expect(yield* billing.checkout(tenantId, "checkout")).toEqual({
          url: "https://checkout.stripe.test/session",
        });
      }),
    { listInvoices, createPortalSession, createCheckoutSession },
  );
  expect(listInvoices).toHaveBeenCalledWith(customer);
  expect(createPortalSession).toHaveBeenCalledWith({
    customer,
    return_url: page,
  });
  expect(createCheckoutSession).toHaveBeenCalledWith(
    expect.objectContaining({
      mode: "subscription",
      customer,
      success_url: `${page}&checkout=success`,
      cancel_url: page,
    }),
  );
});

it("sells credits to a new customer, and marks the payment as a credit purchase", async () => {
  const tenantId = crypto.randomUUID();
  const customer = `cus_${tenantId}`;
  const createCheckoutSession = vi.fn(openCheckout);
  await withBilling((billing) => billing.checkout(tenantId, "topup"), {
    createCustomer: () => Effect.succeed({ id: customer }),
    createCheckoutSession,
  });
  // Refunds and disputes name this payment, not the Checkout session.
  expect(createCheckoutSession).toHaveBeenCalledWith(
    expect.objectContaining({
      mode: "payment",
      customer,
      payment_intent_data: {
        metadata: { kind: "credits", tenantId, credits: "100" },
        setup_future_usage: "off_session",
      },
    }),
  );
});

it.each(["active", "trialing", "past_due", "unpaid", "paused"])(
  "does not sell a second subscription while one is %s",
  async (status) => {
    const tenantId = crypto.randomUUID();
    await withBilling((billing) =>
      Effect.gen(function* () {
        yield* billing.upsertSubscription(
          subscriptionEvent(tenantId, `sub_${tenantId}`, status, 100),
        );
        expect(yield* billing.capabilities(tenantId)).toMatchObject({
          checkoutAvailable: false,
          topupAvailable: true,
          portalAvailable: true,
        });
        const error = yield* billing
          .checkout(tenantId, "checkout")
          .pipe(Effect.flip, Effect.orDie);
        expect(error.code).toBe("conflict");
        yield* billing.checkout(tenantId, "topup");
      }),
    );
  },
);

// An `incomplete` subscription never got its first payment, so the customer may try again.
it.each(["canceled", "incomplete_expired", "incomplete"])(
  "sells a new subscription when the last one is %s",
  async (status) => {
    const tenantId = crypto.randomUUID();
    await withBilling((billing) =>
      Effect.gen(function* () {
        yield* billing.upsertSubscription(
          subscriptionEvent(tenantId, `sub_${tenantId}`, status, 100),
        );
        expect(yield* billing.capabilities(tenantId)).toMatchObject({
          checkoutAvailable: true,
        });
        yield* billing.checkout(tenantId, "checkout");
      }),
    );
  },
);

it("sells no credits while a payment is disputed, because they would be frozen", async () => {
  const tenantId = crypto.randomUUID();
  const dispute = { id: `dp_${tenantId}`, tenantId };
  await withBilling((billing) =>
    Effect.gen(function* () {
      yield* billing.upsertSubscription(
        subscriptionEvent(tenantId, `sub_${tenantId}`, "active", 100),
      );
      yield* billing.recordDispute({ ...dispute, status: "needs_response" });
      const error = yield* billing
        .checkout(tenantId, "topup")
        .pipe(Effect.flip, Effect.orDie);
      expect(error).toMatchObject({
        code: "conflict",
        message:
          "A payment is disputed, so new credits could not be used. Please contact support.",
      });
      yield* billing.recordDispute({ ...dispute, status: "won" });
      yield* billing.checkout(tenantId, "topup");
    }),
  );
});

// Stripe creates a subscription as `incomplete` and activates it when the first payment succeeds.
// Its event times are whole seconds, and events can arrive in any order.
it.each([
  ["incomplete", "active"],
  ["active", "incomplete"],
])(
  "keeps a subscription that was created and paid within one second (%s, then %s)",
  async (first, second) => {
    const tenantId = crypto.randomUUID();
    await withBilling((billing) =>
      Effect.gen(function* () {
        for (const status of [first, second])
          yield* billing.upsertSubscription(
            subscriptionEvent(tenantId, `sub_${tenantId}`, status, 100),
          );
        expect(yield* billing.subscription(tenantId)).toMatchObject([
          { status: "active" },
        ]);
      }),
    );
  },
);

it("keeps the running subscription when an earlier, abandoned Checkout expires", async () => {
  const tenantId = crypto.randomUUID();
  await withBilling((billing) =>
    Effect.gen(function* () {
      // The first card failed, the customer started over, and that one was paid.
      for (const [id, status, updatedAt, accepted] of [
        ["sub_abandoned", "incomplete", 100, true],
        ["sub_paid", "active", 200, true],
        ["sub_abandoned", "incomplete_expired", 300, false],
      ] as const)
        expect(
          yield* billing.upsertSubscription(
            subscriptionEvent(tenantId, id, status, updatedAt),
          ),
        ).toBe(accepted);
      expect(yield* billing.subscription(tenantId)).toMatchObject([
        { stripeSubscriptionId: "sub_paid", status: "active" },
      ]);

      // Its own end still counts, and so does the next subscription.
      for (const [id, status, updatedAt] of [
        ["sub_paid", "canceled", 400],
        ["sub_next", "active", 500],
      ] as const)
        expect(
          yield* billing.upsertSubscription(
            subscriptionEvent(tenantId, id, status, updatedAt),
          ),
        ).toBe(true);
    }),
  );
});
