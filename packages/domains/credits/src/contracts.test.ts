import { expect, it } from "vitest";
import { MeteredActionPublicSchema, positiveAmount } from "./api";

it("rejects fractional, zero and unsafe credit amounts", () => {
  for (const amount of [0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])
    expect(() => positiveAmount(amount)).toThrow();
  expect(positiveAmount(1)).toBe(1);
});

it("omits internal claimToken from MeteredActionPublicSchema", () => {
  expect("claimToken" in MeteredActionPublicSchema.fields).toBe(false);
});
