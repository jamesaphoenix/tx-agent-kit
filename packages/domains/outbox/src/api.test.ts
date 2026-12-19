import { describe, expect, it } from "vitest";
import { EventDelivery, EventDeliveryPublicSchema } from "./api";

describe("outbox public api", () => {
  it("omits internal claimToken from EventDeliveryPublicSchema", () => {
    expect("claimToken" in EventDeliveryPublicSchema.fields).toBe(false);
    expect("claimToken" in EventDelivery.fields).toBe(false);
  });
});
