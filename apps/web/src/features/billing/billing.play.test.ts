// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { failureResponse } from "@tx-agent-kit/runtime/errors";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { Mount } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { UiError } from "@/lib/errors";
import { makeWebTestEnv } from "@/testing";
import { BillingPage } from "./billing-page";
import {
  type CardPayment,
  StripeMount,
  StripeMountEvent,
  StripeService,
  type StripeServiceShape,
} from "./stripe-mount";

const button = (name: string) => HtmlLocator.role("button", { name });

const props = { tenantId: "org-1", admin: true, paid: false };

const recharge = {
  tenantId: "org-1",
  enabled: true,
  threshold: 500,
  monthlyLimitCents: 10000,
  lastAttemptAt: 0,
  pendingPaymentIntentId: null,
  status: "idle",
  clientSecret: null,
} as const;

/** An automatic recharge that the bank wants the customer to confirm. */
const waitingPayment = {
  ...recharge,
  pendingPaymentIntentId: "pi_123",
  status: "requires_action",
  clientSecret: "pi_123_secret_abc",
} as const;

const waitingKey = "pk_test_confirm";
const waitingCard: CardPayment = {
  publishableKey: waitingKey,
  clientSecret: "pi_123_secret_abc",
};

describe("BillingPage", () => {
  it.effect("shows the subscription and saves the recharge settings", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/billing",
        billing: {
          subscription: [
            {
              tenantId: "org-1",
              status: "active",
              priceId: "price_pro",
              updatedAt: 1_700_000_000_000,
            },
          ],
          recharge,
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(BillingPage, props);

        yield* play.expect(Locator.text("active")).toExist();
        yield* play.expect(Locator.text("Automatic credit recharge")).toExist();
        // A second plan would bill the organization twice.
        yield* play.expect(button("Choose a plan")).toHaveCount(0);
        yield* play.expect(button("Manage subscription")).toExist();
        // Nothing waits for the customer, so there is no card to ask about.
        yield* play.expect(button("Confirm payment")).toHaveCount(0);
        yield* play.expect(button("Pay with another card")).toHaveCount(0);
        yield* play.expect(Locator.text("Payment received")).toBeAbsent();

        yield* play.type(
          HtmlLocator.label("Recharge below this credit balance"),
          "2500",
        );
        yield* play.type(
          HtmlLocator.label("Monthly purchase limit (billing currency)"),
          "250",
        );
        yield* play.click(button("Save recharge settings"));
        expect(env.billing.recharge.threshold).toBe(2500);
        expect(env.billing.recharge.monthlyLimitCents).toBe(25000);
      }).pipe(env.provide);
    }),
  );

  it.effect("shows a failed checkout beside its buttons only", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/billing",
        billing: {
          subscription: [],
          billingCapabilities: {
            checkoutAvailable: true,
            portalAvailable: false,
            topupAvailable: true,
            message: null,
          },
          recharge,
        },
        customResponder: (req) =>
          req.pathname.endsWith("/billing/checkout")
            ? failureResponse("unavailable", "Stripe checkout offline.")
            : new Response(null, { status: 418 }),
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(BillingPage, props);

        yield* play.click(button("Choose a plan"));
        yield* play
          .expect(
            Locator.text("Stripe checkout offline.").pipe(
              Locator.inside(Locator.attr("data-slot", "billing-action-error")),
            ),
          )
          .toExist();
        yield* play.expect(Locator.text("Stripe checkout offline.")).toHaveCount(1);
      }).pipe(env.provide);
    }),
  );

  it.effect("asks for a waiting payment until the customer has confirmed it", () =>
    Effect.gen(function* () {
      const confirmed: CardPayment[] = [];
      let declined = true;
      const env = makeWebTestEnv({
        url: "/billing",
        billing: {
          stripePublicKey: { key: waitingKey },
          recharge: waitingPayment,
        },
        stripe: {
          confirmCardPayment: (payment) => {
            confirmed.push(payment);
            return declined
              ? new UiError({ code: "card_declined", message: "Your card was declined." })
              : Effect.void;
          },
        },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(BillingPage, props);
        const confirmBox = Locator.attr("data-slot", "confirm-payment");

        // The saved card comes first, and what went wrong shows right there.
        yield* play.click(button("Confirm payment"));
        expect(confirmed).toEqual([waitingCard]);
        yield* play
          .expect(
            Locator.text("Your card was declined.").pipe(Locator.inside(confirmBox)),
          )
          .toExist();
        yield* play.expect(Locator.text("Your card was declined.")).toHaveCount(1);

        // Another card: nothing to confirm before Stripe has drawn its form.
        yield* play.click(button("Pay with another card"));
        yield* play.expect(Locator.text("Your card was declined.")).toBeAbsent();
        yield* play.expectMount(StripeMount({ publishableKey: waitingKey }));
        yield* play.expect(Locator.text("Loading the card form...")).toExist();
        yield* play.expect(button("Confirm payment")).toHaveAttribute("disabled");
        yield* play.mounted(
          StripeMount,
          StripeMountEvent.Ready({ cardElementId: "card-handle-42" }),
        );
        yield* play.expect(Locator.text("Loading the card form...")).toBeAbsent();

        // Back to the saved card and again to the form, which starts over.
        yield* play.click(button("Use the saved card"));
        yield* play
          .expect(Locator.attr("data-slot", "stripe-card-mount"))
          .toHaveCount(0);
        yield* play.click(button("Pay with another card"));
        yield* play.mounted(
          StripeMount,
          StripeMountEvent.Ready({ cardElementId: "card-handle-43" }),
        );

        declined = false;
        yield* play.submit(confirmBox);
        expect(confirmed.slice(1)).toEqual([
          { ...waitingCard, cardElementId: "card-handle-43" },
        ]);
        // Stripe tells the API a moment later. Until then the page must not ask again.
        yield* play.expect(confirmBox).toHaveCount(0);
        yield* play.expect(Locator.text("requires action")).toExist();

        env.billing.recharge = { ...recharge };
        env.billing.creditAccount = { ...env.billing.creditAccount, balance: 7500 };
        yield* TestClock.adjust("2 seconds");
        yield* play.expect(Locator.text("7,500")).toExist();
        yield* play.expect(Locator.text("requires action")).toBeAbsent();
      }).pipe(env.provide);
    }),
  );

  it.effect("tells someone who comes back from Stripe that the payment arrived, and shows what it bought", () =>
    Effect.gen(function* () {
      const env = makeWebTestEnv({
        url: "/billing?checkout=success",
        billing: { subscription: [], recharge },
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(BillingPage, { ...props, paid: true });

        yield* play.expect(Locator.text("Payment received")).toExist();
        yield* play.expect(Locator.text("Free")).toExist();

        env.billing.subscription = [
          {
            tenantId: "org-1",
            status: "active",
            priceId: "price_pro",
            updatedAt: 1_700_000_000_000,
          },
        ];
        yield* TestClock.adjust("2 seconds");
        yield* play.expect(Locator.text("active")).toExist();
      }).pipe(env.provide);
    }),
  );
});

describe("StripeMount", () => {
  /** Runs the mount as the page does, and takes its element out of the page again. */
  const mountOnce = (
    mountCard: StripeServiceShape["mountCard"],
    whileMounted: (events: ReadonlyArray<StripeMountEvent>) => void,
  ) =>
    Effect.gen(function* () {
      const events: StripeMountEvent[] = [];
      yield* Mount.run(StripeMount, {
        node: document.createElement("div"),
        args: { publishableKey: "pk_test_scope" },
        send: (event) => Effect.sync(() => events.push(event)),
      });
      whileMounted(events);
    }).pipe(
      Effect.scoped,
      Effect.provideService(StripeService, {
        mountCard,
        confirmCardPayment: () => Effect.void,
      }),
    );

  it.effect("puts Stripe's card form away with its element", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      yield* mountOnce(
        ({ publishableKey }) =>
          Effect.sync(() => {
            calls.push(`mount ${publishableKey}`);
            return {
              elementId: "card-1",
              unmount: () => calls.push("unmount"),
              destroy: () => calls.push("destroy"),
            };
          }),
        (events) => {
          expect(events).toEqual([StripeMountEvent.Ready({ cardElementId: "card-1" })]);
          expect(calls).toEqual(["mount pk_test_scope"]);
        },
      );
      expect(calls).toEqual(["mount pk_test_scope", "unmount", "destroy"]);
    }),
  );

  it.effect("reports a card form that Stripe cannot draw", () =>
    mountOnce(
      () =>
        new UiError({ code: "StripeLoadError", message: "Failed to load Stripe.js." }),
      (events) => {
        expect(events).toEqual([
          StripeMountEvent.Failed({ message: "Failed to load Stripe.js." }),
        ]);
      },
    ),
  );
});
