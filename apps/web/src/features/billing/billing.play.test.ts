// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { errorResponse, makeWebTestEnv } from "@/testing";
import { BillingPage } from "./billing-page";
import { CreditsPage } from "./credits-page";
import { StripeMount, StripeMountEvent, StripeService } from "./stripe-mount";
import { StripeServiceTest } from "./testing";

describe("CreditsPage, BillingPage, and StripeMount lifecycle", () => {
  it.effect(
    "CreditsPage displays balance, paginates/filters ledger with @tx-agent-kit/query, and saves monthly spend cap",
    () =>
      Effect.gen(function* () {
        const env = makeWebTestEnv({
          url: "/credits",
          billing: {
            creditAccount: {
              tenantId: "org-1",
              balance: 4_500,
              frozen: false,
              spendCap: 10_000,
              createdAt: 1_700_000_000_000,
            },
            creditLedger: [
              {
                id: "led-1",
                tenantId: "org-1",
                kind: "grant",
                amount: 5000,
                reference: "starter-grant",
                createdAt: 1_700_000_100_000,
              },
              {
                id: "led-2",
                tenantId: "org-1",
                kind: "settle",
                amount: -300,
                reference: "render-job-1",
                createdAt: 1_700_000_200_000,
              },
              {
                id: "led-3",
                tenantId: "org-1",
                kind: "settle",
                amount: -200,
                reference: "agent-run-2",
                createdAt: 1_700_000_300_000,
              },
            ],
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(CreditsPage, {
            tenantId: "org-1",
            admin: true,
            pageSize: 2,
          });

          yield* play.expect(Locator.text("4,500")).toExist();
          yield* play.expect(Locator.text("agent-run-2")).toExist();
          yield* play.expect(Locator.text("render-job-1")).toExist();
          yield* play.expect(Locator.text("Showing 1-2 of 3")).toExist();

          yield* play.click(HtmlLocator.role("button", { name: "Next" }));
          yield* play.expect(Locator.text("starter-grant")).toExist();
          yield* play.expect(Locator.text("Showing 3-3 of 3")).toExist();

          // Save a new monthly spend cap.
          yield* play.type(HtmlLocator.label("Monthly credit cap"), "25000");
          yield* play.click(
            HtmlLocator.role("button", { name: "Save spending cap" }),
          );
          expect(env.billing.creditAccount.spendCap).toBe(25_000);
        }).pipe(env.provide);
      }),
  );

  it.effect(
    "BillingPage shows subscription, updates recharge settings, and mounts/unmounts StripeMount deterministically",
    () =>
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
            stripePublicKey: { key: "pk_test_effect_ui" },
            recharge: {
              tenantId: "org-1",
              enabled: false,
              threshold: 1000,
              monthlyLimitCents: 10000,
              lastAttemptAt: 0,
              pendingPaymentIntentId: null,
              status: "idle",
              clientSecret: null,
            },
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(BillingPage, {
            tenantId: "org-1",
            admin: true,
          });

          yield* play.expect(Locator.text("active")).toExist();
          yield* play.expect(Locator.text("Automatic credit recharge")).toExist();
          // A second plan would bill the organization twice.
          yield* play
            .expect(HtmlLocator.role("button", { name: "Choose a plan" }))
            .toHaveCount(0);
          yield* play
            .expect(HtmlLocator.role("button", { name: "Manage subscription" }))
            .toExist();

          // Update recharge threshold & monthly limit.
          yield* play.type(
            HtmlLocator.label("Recharge below this credit balance"),
            "2500",
          );
          yield* play.type(
            HtmlLocator.label("Monthly purchase limit (billing currency)"),
            "250",
          );
          yield* play.click(
            HtmlLocator.role("button", { name: "Save recharge settings" }),
          );
          expect(env.billing.recharge.threshold).toBe(2500);
          expect(env.billing.recharge.monthlyLimitCents).toBe(25000);

          // Mount Stripe card element via Effect UI Mount.make lifecycle.
          yield* play.click(
            HtmlLocator.role("button", { name: "Mount Stripe card element" }),
          );
          const expectedMount = StripeMount({
            publishableKey: "pk_test_effect_ui",
          });
          yield* play.expectMount(expectedMount);

          // Resolve mount emission and verify ready indicator.
          yield* play.mounted(
            StripeMount,
            StripeMountEvent.Ready({
              publishableKey: "pk_test_effect_ui",
              cardElementId: "test-stripe-card-1",
            }),
          );
          yield* play
            .expect(Locator.text("Stripe card element ready."))
            .toExist();

          // Hide widget -> unmounts cleanly.
          yield* play.click(
            HtmlLocator.role("button", { name: "Hide card confirmation" }),
          );
          yield* play
            .expect(Locator.attr("data-slot", "stripe-card-mount"))
            .toHaveCount(0);
        }).pipe(env.provide);
      }),
  );

  it.effect(
    "StripeServiceTest acquireRelease invokes mountCard and cleans up unmount/destroy on Scope close",
    () =>
      Effect.gen(function* () {
        let mountedCount = 0;
        let unmountedCount = 0;
        let destroyedCount = 0;

        const stripeLayer = StripeServiceTest({
          mountCard: ({ node }) =>
            Effect.sync(() => {
              mountedCount += 1;
              node.setAttribute("data-stripe-mounted", "true");
              return {
                elementId: "test-stripe-card-scope",
                unmount: () => {
                  unmountedCount += 1;
                  node.removeAttribute("data-stripe-mounted");
                },
                destroy: () => {
                  destroyedCount += 1;
                },
              };
            }),
        });

        const hostNode = document.createElement("div");

        yield* Effect.scoped(
          Layer.build(stripeLayer).pipe(
            Effect.flatMap((services) =>
              Effect.gen(function* () {
                const stripe = yield* StripeService;
                yield* Effect.acquireRelease(
                  stripe.mountCard({
                    publishableKey: "pk_test_scope",
                    node: hostNode,
                  }),
                  (handle) =>
                    Effect.sync(() => {
                      handle.unmount();
                      handle.destroy();
                    }),
                );
                expect(mountedCount).toBe(1);
                expect(hostNode.getAttribute("data-stripe-mounted")).toBe(
                  "true",
                );
              }).pipe(Effect.provide(services)),
            ),
          ),
        );

        expect(unmountedCount).toBe(1);
        expect(destroyedCount).toBe(1);
        expect(hostNode.getAttribute("data-stripe-mounted")).toBeNull();
      }),
  );

  it.effect(
    "connects mounted Stripe card element handle to Confirm payment and isolates actionError from rechargeError",
    () =>
      Effect.gen(function* () {
        const confirmCalls: Array<{
          readonly publishableKey: string;
          readonly clientSecret: string;
          readonly cardElementId?: string | undefined;
        }> = [];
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
            stripePublicKey: { key: "pk_test_confirm" },
            recharge: {
              tenantId: "org-1",
              enabled: true,
              threshold: 500,
              monthlyLimitCents: 10000,
              lastAttemptAt: 0,
              pendingPaymentIntentId: "pi_123",
              status: "requires_action",
              clientSecret: "pi_123_secret_abc",
            },
          },
          stripe: {
            confirmCardPayment: (opts) => {
              confirmCalls.push(opts);
              return Effect.void;
            },
          },
          customResponder: (req) => {
            if (
              req.method === "POST" &&
              req.pathname.endsWith("/billing/checkout")
            ) {
              return errorResponse(
                "UnavailableError",
                "Stripe checkout offline.",
                503,
              );
            }
            return new Response(null, { status: 418 });
          },
        });

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(BillingPage, {
            tenantId: "org-1",
            admin: true,
          });

          // Checkout failure renders in Plan and payments (actionError), NOT in Automatic recharge form.
          yield* play.click(
            HtmlLocator.role("button", { name: "Choose a plan" }),
          );
          yield* play
            .expect(
              Locator.text("Stripe checkout offline.").pipe(
                Locator.inside(
                  Locator.attr("data-slot", "billing-action-error"),
                ),
              ),
            )
            .toExist();
          // Ensure recharge form itself does NOT contain the checkout error.
          const actionErrors = Locator.text("Stripe checkout offline.").all(
            play.root.container,
          );
          expect(actionErrors).toHaveLength(1);

          // Mount Stripe card element, resolve with cardElementId, and submit Confirm payment.
          yield* play.click(
            HtmlLocator.role("button", { name: "Mount Stripe card element" }),
          );
          yield* play.expectMount(
            StripeMount({
              publishableKey: "pk_test_confirm",
              clientSecret: "pi_123_secret_abc",
            }),
          );
          yield* play.mounted(
            StripeMount,
            StripeMountEvent.Ready({
              publishableKey: "pk_test_confirm",
              cardElementId: "card-handle-42",
            }),
          );
          yield* play.submit(Locator.attr("data-slot", "stripe-card-form"));
          expect(confirmCalls).toEqual([
            {
              publishableKey: "pk_test_confirm",
              clientSecret: "pi_123_secret_abc",
              cardElementId: "card-handle-42",
            },
          ]);
        }).pipe(env.provide);
      }),
  );
});
