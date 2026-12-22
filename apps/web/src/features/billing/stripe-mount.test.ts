import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StripeService, StripeServiceLive } from "./stripe-mount";

const stripe = {
  retrievePaymentIntent: vi.fn(),
  confirmCardPayment: vi.fn(),
};
vi.mock("@stripe/stripe-js", () => ({
  loadStripe: () => Promise.resolve(stripe),
}));

const confirm = () =>
  Effect.runPromise(
    StripeService.use((service) =>
      service.confirmCardPayment({
        publishableKey: "pk_test_fixture",
        clientSecret: "pi_1_secret",
      }),
    ).pipe(Effect.provide(StripeServiceLive)),
  );

describe("confirming a payment without typing the card again", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("uses the card the bank asked about", async () => {
    // Stripe takes the card off a payment that failed, and only names it in the error.
    stripe.retrievePaymentIntent.mockResolvedValue({
      paymentIntent: {
        id: "pi_1",
        payment_method: null,
        last_payment_error: { payment_method: { id: "pm_saved" } },
      },
    });
    stripe.confirmCardPayment.mockResolvedValue({
      paymentIntent: { id: "pi_1", status: "succeeded" },
    });
    await confirm();
    expect(stripe.retrievePaymentIntent).toHaveBeenCalledWith("pi_1_secret");
    expect(stripe.confirmCardPayment).toHaveBeenCalledWith("pi_1_secret", {
      payment_method: "pm_saved",
    });
  });

  it("shows Stripe's message when the payment cannot be found", async () => {
    stripe.retrievePaymentIntent.mockResolvedValue({
      error: { code: "resource_missing", message: "No such payment." },
    });
    await expect(confirm()).rejects.toMatchObject({
      message: "No such payment.",
    });
    expect(stripe.confirmCardPayment).not.toHaveBeenCalled();
  });
});
