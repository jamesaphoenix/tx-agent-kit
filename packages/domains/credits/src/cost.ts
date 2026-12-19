import { BigDecimal, Effect, Option } from "effect";
import { failure } from "@tx-agent-kit/runtime/errors";
export type PricingPolicy = {
  id: string;
  creditsPerUsd: string;
  markupBasisPoints: number;
};
export const priceUsage = (providerCostUsd: string, policy: PricingPolicy) =>
  Effect.gen(function* () {
    if (providerCostUsd.length > 128 || policy.creditsPerUsd.length > 128)
      return yield* failure("invalid", "Pricing decimal exceeds the precision limit");
    const cost = BigDecimal.fromString(providerCostUsd),
      rate = BigDecimal.fromString(policy.creditsPerUsd);
    if (
      Option.isNone(cost) ||
      Option.isNone(rate) ||
      Math.abs(cost.value.scale) > 18 ||
      Math.abs(rate.value.scale) > 18 ||
      cost.value.value.toString().length > 64 ||
      rate.value.value.toString().length > 64 ||
      BigDecimal.isNegative(cost.value) ||
      !BigDecimal.isPositive(rate.value) ||
      !Number.isSafeInteger(policy.markupBasisPoints) ||
      policy.markupBasisPoints < 10000 ||
      !policy.id
    )
      return yield* failure("invalid", "Invalid cost or pricing policy");
    const markup = BigDecimal.make(BigInt(policy.markupBasisPoints), 4);
    const chargedCredits = BigDecimal.toNumberUnsafe(
      BigDecimal.ceil(
        BigDecimal.multiply(
          BigDecimal.multiply(cost.value, rate.value),
          markup,
        ),
      ),
    );
    if (!Number.isSafeInteger(chargedCredits) || chargedCredits < 0)
      return yield* failure("invalid", "Priced usage exceeds safe credit units");
    return {
      providerCostUsd: BigDecimal.format(cost.value),
      chargedCredits,
      pricingPolicyId: policy.id,
    };
  });
