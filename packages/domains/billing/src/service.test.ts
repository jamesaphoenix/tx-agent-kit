import { describe, expect, it } from "vitest";
import { SubscriptionPublicSchema } from "./api";
import { billingCapabilities } from "./service";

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

describe("SubscriptionPublicSchema", () => {
  it("leaves out the Stripe ids", () => {
    expect(SubscriptionPublicSchema.fields).not.toHaveProperty(
      "stripeCustomerId",
    );
    expect(SubscriptionPublicSchema.fields).not.toHaveProperty(
      "stripeSubscriptionId",
    );
  });
});
