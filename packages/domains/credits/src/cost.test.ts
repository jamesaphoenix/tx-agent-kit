import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { priceUsage, type PricingPolicy } from "./cost";

/** 1,000 credits for each dollar, plus a 20% markup. */
const policy: PricingPolicy = {
  id: "standard-v1",
  creditsPerUsd: "1000",
  markupBasisPoints: 12000,
};

const price = (dollars: string, changes: Partial<PricingPolicy> = {}) =>
  Effect.runPromise(priceUsage(dollars, { ...policy, ...changes }));

const refusal = (dollars: string, changes: Partial<PricingPolicy> = {}) =>
  Effect.runPromise(Effect.flip(priceUsage(dollars, { ...policy, ...changes })));

describe("what a customer pays for provider usage", () => {
  it("adds the markup to the provider's cost and says which policy priced it", async () => {
    expect(await price("0.01")).toEqual({
      providerCostUsd: "0.01",
      chargedCredits: 12,
      pricingPolicyId: "standard-v1",
    });
  });

  it("rounds a part of a credit up, once, after the markup", async () => {
    expect((await price("0.001")).chargedCredits).toBe(2);
    // 1.5 credits plus 20% is 1.8. Rounding before the markup as well would charge 3.
    expect((await price("0.0015")).chargedCredits).toBe(2);
  });

  it("charges nothing when the provider charged nothing", async () => {
    // Every metered job starts by pricing 0 dollars.
    expect((await price("0")).chargedCredits).toBe(0);
  });

  it("charges the plain rate when there is no markup", async () => {
    expect((await price("2", { markupBasisPoints: 10000 })).chargedCredits).toBe(2000);
  });

  it("charges the largest exact number of credits, and refuses anything above it", async () => {
    const oneToOne = { creditsPerUsd: "1", markupBasisPoints: 10000 };
    expect((await price("9007199254740991", oneToOne)).chargedCredits).toBe(9007199254740991);
    expect(await refusal("9007199254740992", oneToOne)).toMatchObject({
      code: "invalid",
      message: "Priced usage exceeds safe credit units",
    });
  });
});

describe("prices that are refused", () => {
  const invalid = { code: "invalid", message: "Invalid cost or pricing policy" };

  it.each([
    ["is not a number", "NaN"],
    ["is below zero", "-0.01"],
    ["has more than 18 decimals", "0.0000000000000000001"],
    ["is raised to a power above 18", "1e19"],
    ["has more than 64 digits", "1".repeat(65)],
  ])("refuses a cost that %s", async (_reason, dollars) => {
    expect(await refusal(dollars)).toMatchObject(invalid);
  });

  it.each([
    ["a rate that is not a number", { creditsPerUsd: "free" }],
    ["a rate of zero", { creditsPerUsd: "0" }],
    ["a rate below zero", { creditsPerUsd: "-1000" }],
    ["a rate with more than 18 decimals", { creditsPerUsd: "0.0000000000000000001" }],
    ["a rate raised to a power above 18", { creditsPerUsd: "1e19" }],
    ["a rate with more than 64 digits", { creditsPerUsd: "1".repeat(65) }],
    ["a price below cost", { markupBasisPoints: 9999 }],
    ["a markup that is not a whole number", { markupBasisPoints: 12000.5 }],
    ["a policy without a name", { id: "" }],
  ])("refuses %s, even for free usage", async (_reason, changes) => {
    expect(await refusal("0", changes)).toMatchObject(invalid);
  });

  it("accepts the smallest and largest numbers that are still exact", async () => {
    expect((await price("0.000000000000000001")).chargedCredits).toBe(1);
    expect((await price("1e18", { creditsPerUsd: "0.000000000000000001" })).chargedCredits).toBe(2);
    expect((await price("0", { creditsPerUsd: "1e18" })).chargedCredits).toBe(0);
    expect((await price("0", { creditsPerUsd: "1".repeat(64) })).chargedCredits).toBe(0);
  });

  it("does not try to read a number written with more than 128 characters", async () => {
    const padded = (length: number) => "1".padStart(length, "0");
    const tooLong = { code: "invalid", message: "Pricing decimal exceeds the precision limit" };
    expect((await price(padded(128), { creditsPerUsd: padded(128) })).chargedCredits).toBe(2);
    expect(await refusal(padded(129))).toMatchObject(tooLong);
    expect(await refusal("1", { creditsPerUsd: padded(129) })).toMatchObject(tooLong);
  });
});
