import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { StripePayments, stripePaymentsLayer } from "./payments";

/** Answer every Stripe request with this body, and keep what the SDK really sent. */
const stripeAnswers = (body: object) => {
  const sent: string[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    const params = String(init.body ?? "");
    sent.push(`${init.method} ${pathname}${search} ${params}`.trim());
    return Promise.resolve(Response.json(body));
  });
  return sent;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it("finds the payment method Checkout saved last", async () => {
  const sent = stripeAnswers({
    object: "list",
    data: [{ id: "pm_newest" }],
    has_more: true,
  });
  await expect(
    Effect.runPromise(
      StripePayments.use((stripe) => stripe.savedPaymentMethod("cus_1")).pipe(
        Effect.provide(stripePaymentsLayer("sk_test_fixture")),
      ),
    ),
  ).resolves.toBe("pm_newest");
  expect(sent).toEqual(["GET /v1/customers/cus_1/payment_methods?limit=1"]);
});

it("makes a payment first and charges it in a separate request", async () => {
  const sent = stripeAnswers({ id: "pi_1", object: "payment_intent" });
  await Effect.runPromise(
    StripePayments.use((stripe) =>
      Effect.gen(function* () {
        const input = {
          customer: "cus_1",
          payment_method: "pm_1",
          amount: 100,
          currency: "gbp",
        };
        const { id } = yield* stripe.createIntent(input, "key_1");
        yield* stripe.confirmIntent(id);
      }),
    ).pipe(Effect.provide(stripePaymentsLayer("sk_test_fixture"))),
  );
  expect(sent).toEqual([
    "POST /v1/payment_intents customer=cus_1&payment_method=pm_1&amount=100&currency=gbp",
    "POST /v1/payment_intents/pi_1/confirm off_session=true",
  ]);
});
