import {
  connect,
  ControlDatabase,
  type DomainError,
} from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect, Layer } from "effect";
import { expect, it } from "vitest";
import { Billing, BillingConfiguration } from "./service";
import { stripePaymentsTest } from "./testing";

/** Billing on the real control database, with a Stripe that can only open Checkout. */
const withBilling = <A>(
  use: (service: typeof Billing.Service) => Effect.Effect<A, DomainError>,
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
          Layer.provide(
            stripePaymentsTest({
              createCheckoutSession: () =>
                Effect.succeed({ url: "https://checkout.stripe.test/session" }),
            }),
          ),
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
