import { describe, expect, it } from "vitest";
import { billingCapabilities } from "./api";

const settings = {
  secret: "sk_test_example",
  priceId: "price_plan",
  topupPriceId: "price_topup",
  topupCredits: "500",
};

describe("what a customer can do on the billing page", () => {
  it("offers everything to a customer once billing is set up", () => {
    expect(billingCapabilities(settings, "cus_example")).toEqual({
      checkoutAvailable: true,
      topupAvailable: true,
      portalAvailable: true,
      message: null,
    });
  });

  it("opens the billing portal only for an existing Stripe customer", () => {
    expect(billingCapabilities(settings)).toEqual({
      checkoutAvailable: true,
      topupAvailable: true,
      portalAvailable: false,
      message: null,
    });
  });

  it("offers nothing without a Stripe key, and says the workspace still works", () => {
    expect(billingCapabilities({ ...settings, secret: "" }, "cus_example")).toEqual({
      checkoutAvailable: false,
      topupAvailable: false,
      portalAvailable: false,
      message: expect.stringContaining("You can continue using your workspace"),
    });
  });

  it("sends the customer to support when there is no plan to buy, but still sells credits", () => {
    expect(billingCapabilities({ ...settings, priceId: "" }, "cus_example")).toEqual({
      checkoutAvailable: false,
      topupAvailable: true,
      portalAvailable: true,
      message: expect.stringContaining("Contact support to choose a plan"),
    });
  });

  it("sells no credits without a price for them", () => {
    expect(billingCapabilities({ ...settings, topupPriceId: "" }).topupAvailable).toBe(false);
  });

  it.each(["", "0", "-500", "12.5", "lots"])(
    "sells no credits when the amount to add is %j",
    (topupCredits) => {
      expect(billingCapabilities({ ...settings, topupCredits }).topupAvailable).toBe(false);
    },
  );
});
