import type { PricingPolicy } from "@tx-agent-kit/credits";
/** Product-owned pricing. Existing fixed-price credit units are unchanged. */
export const pricingPolicies: Readonly<Record<string, PricingPolicy>> = {
  "standard-v1": {
    id: "standard-v1",
    creditsPerUsd: "1000",
    markupBasisPoints: 12000,
  },
};

export const pricingPolicy = (id: string): PricingPolicy | undefined =>
  Object.hasOwn(pricingPolicies, id) ? pricingPolicies[id] : undefined;
