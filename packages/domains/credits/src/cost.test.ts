import { Effect } from "effect";
import { expect, it } from "vitest";
import { priceUsage } from "./cost";
const policy = {
  id: "standard-v1",
  creditsPerUsd: "1000",
  markupBasisPoints: 12000,
};
it("rounds once after exact decimal pricing and rejects unsafe amounts", async () => {
  expect(await Effect.runPromise(priceUsage("0.001", policy))).toEqual({
    providerCostUsd: "0.001",
    chargedCredits: 2,
    pricingPolicyId: "standard-v1",
  });
  expect(
    (await Effect.runPromise(priceUsage("0.01", policy))).chargedCredits,
  ).toBe(12);
  for (const cost of [
    "-1",
    "NaN",
    "1e99",
    "1e1000000",
    "0.0000000000000000001",
  ])
    await expect(Effect.runPromise(priceUsage(cost, policy))).rejects.toThrow();
  await expect(
    Effect.runPromise(priceUsage("1", { ...policy, markupBasisPoints: 9999 })),
  ).rejects.toThrow();
});
