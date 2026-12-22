import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { StripePayments, stripePaymentsLayer } from "./payments";

/** Answer Stripe requests with these bodies, repeating the last, and keep what the SDK really sent. */
const stripeAnswers = (...bodies: object[]) => {
  const sent: string[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    const params = String(init.body ?? "");
    sent.push(`${init.method} ${pathname}${search} ${params}`.trim());
    return Promise.resolve(Response.json(bodies[Math.min(sent.length, bodies.length) - 1]));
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

it("reads every invoice, also when Stripe has more than one page", async () => {
  const sent = stripeAnswers(
    { object: "list", url: "/v1/invoices", data: [{ id: "in_newest" }], has_more: true },
    { object: "list", url: "/v1/invoices", data: [{ id: "in_oldest" }], has_more: false },
  );
  await expect(
    Effect.runPromise(
      StripePayments.use((stripe) => stripe.listInvoices("cus_1")).pipe(
        Effect.provide(stripePaymentsLayer("sk_test_fixture")),
      ),
    ),
  ).resolves.toEqual([{ id: "in_newest" }, { id: "in_oldest" }]);
  expect(sent).toEqual([
    "GET /v1/invoices?customer=cus_1&limit=100",
    "GET /v1/invoices?customer=cus_1&limit=100&starting_after=in_newest",
  ]);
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
