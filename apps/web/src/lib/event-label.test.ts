import { describe, expect, it } from "@effect/vitest";
import { formatEventLabel } from "./event-label";

describe("formatEventLabel", () => {
  it("keeps a multi-word action and drops the domain", () => {
    expect(formatEventLabel("billing: payment_failed")).toBe("Payment failed");
  });

  it("prefixes a single-word action with its domain", () => {
    expect(formatEventLabel("billing: renewed")).toBe("Billing renewed");
  });

  it("returns other text unchanged", () => {
    expect(formatEventLabel("Welcome to the team")).toBe("Welcome to the team");
  });
});
