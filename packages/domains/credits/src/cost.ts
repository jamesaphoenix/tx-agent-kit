import { BigDecimal, Effect, Option } from "effect";
import { failure } from "@tx-agent-kit/runtime/errors";
export type PricingPolicy = {
  id: string;
  creditsPerUsd: string;
  markupBasisPoints: number;
};
const isWithinDecimalPrecision = (value: BigDecimal.BigDecimal) =>
  Math.abs(value.scale) <= 18 && value.value.toString().length <= 64;

const isValidPricingPolicy = (policy: PricingPolicy) =>
  Boolean(policy.id) &&
  Number.isSafeInteger(policy.markupBasisPoints) &&
  policy.markupBasisPoints >= 10000;

export const priceUsage = (providerCostUsd: string, policy: PricingPolicy) =>
  Effect.gen(function* () {
    if (providerCostUsd.length > 128 || policy.creditsPerUsd.length > 128)
      return yield* failure("invalid", "Pricing decimal exceeds the precision limit");
    const cost = BigDecimal.fromString(providerCostUsd),
      rate = BigDecimal.fromString(policy.creditsPerUsd);
    if (
      Option.isNone(cost) ||
      Option.isNone(rate) ||
      !isWithinDecimalPrecision(cost.value) ||
      !isWithinDecimalPrecision(rate.value) ||
      BigDecimal.isNegative(cost.value) ||
      !BigDecimal.isPositive(rate.value) ||
      !isValidPricingPolicy(policy)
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
