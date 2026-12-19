import { describe, expect, it } from "vitest";
import {
  deliveryFailureOutcome,
  OUTBOX_RETRY,
  outboxRetryDelayMs,
} from "./outbox-retry";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("outbox retry schedule", () => {
  it("starts at one minute (the recovery sweep interval), doubles, and caps at 30 minutes, dead after five days", () => {
    expect(OUTBOX_RETRY).toEqual({
      policy: {
        initialDelayMs: MINUTE,
        maxDelayMs: 30 * MINUTE,
        multiplier: 2,
        jitterRatio: 0.2,
      },
      deadAfterMs: 5 * DAY,
    });
    expect(
      Array.from({ length: 9 }, (_, index) =>
        outboxRetryDelayMs(index + 1, () => 0),
      ),
    ).toEqual([1, 2, 4, 8, 16, 30, 30, 30, 30].map((m) => m * MINUTE));
  });

  it("is monotonic and never exceeds the cap at any jitter", () => {
    for (const random of [0, 0.5, 1]) {
      let previous = 0;
      for (let attempt = 1; attempt <= 200; attempt++) {
        const delay = outboxRetryDelayMs(attempt, () => random);
        expect(delay).toBeGreaterThanOrEqual(previous);
        expect(delay).toBeLessThanOrEqual(30 * MINUTE);
        previous = delay;
      }
    }
  });

  it("jitters each delay within [80%, 100%] of its base", () => {
    for (let attempt = 1; attempt <= 10; attempt++) {
      const base = outboxRetryDelayMs(attempt, () => 0);
      for (let sample = 0; sample < 50; sample++) {
        const delay = outboxRetryDelayMs(attempt);
        expect(delay).toBeGreaterThanOrEqual(Math.floor(base * 0.8));
        expect(delay).toBeLessThanOrEqual(base);
      }
    }
  });
});

describe("deliveryFailureOutcome", () => {
  it("keeps retrying with backoff for any attempt count inside the five-day window", () => {
    const createdAt = 1_000_000;
    const now = createdAt + 5 * DAY - 1;
    expect(
      deliveryFailureOutcome({ attempts: 500, createdAt, now, random: () => 0 }),
    ).toEqual({ status: "pending", nextAttemptAt: now + 30 * MINUTE });
    expect(
      deliveryFailureOutcome({ attempts: 1, createdAt, now: createdAt, random: () => 0 }),
    ).toEqual({ status: "pending", nextAttemptAt: createdAt + MINUTE });
  });

  it("marks the delivery dead only once five days have elapsed since the event was created", () => {
    const createdAt = 1_000_000;
    expect(
      deliveryFailureOutcome({ attempts: 1, createdAt, now: createdAt + 5 * DAY }),
    ).toEqual({ status: "dead" });
  });
});

/**
 * Simulates the dispatcher against a Temporal outage starting when the event is
 * written. The recovery sweep runs every minute, so an attempt happens at the
 * first sweep at or after its next_attempt_at.
 */
const simulateOutage = (outageMs: number, random: () => number) => {
  const sweep = MINUTE;
  const createdAt = 0;
  let now = createdAt;
  for (let attempts = 1; ; attempts++) {
    if (now >= outageMs) return { status: "accepted" as const, attempts, now };
    const outcome = deliveryFailureOutcome({ attempts, createdAt, now, random });
    if (outcome.status === "dead") return { status: "dead" as const, attempts, now };
    now = Math.ceil(outcome.nextAttemptAt / sweep) * sweep;
  }
};

describe("Temporal outage scenarios", () => {
  it("delivers after one-day and four-day outages, within one capped delay of recovery", () => {
    for (const outage of [DAY, 4 * DAY])
      for (const random of [() => 0, () => 0.5, () => 1, Math.random]) {
        const result = simulateOutage(outage, random);
        expect(result.status).toBe("accepted");
        expect(result.now - outage).toBeLessThanOrEqual(30 * MINUTE + MINUTE);
      }
  });

  it("still delivers an outage that ends just inside the window", () => {
    expect(simulateOutage(5 * DAY - HOUR, () => 0).status).toBe("accepted");
    expect(simulateOutage(5 * DAY - HOUR, () => 1).status).toBe("accepted");
  });

  it("ends dead after a six-day outage, no earlier than five days", () => {
    for (const random of [() => 0, () => 1]) {
      const result = simulateOutage(6 * DAY, random);
      expect(result.status).toBe("dead");
      expect(result.now).toBeGreaterThanOrEqual(5 * DAY);
      expect(result.now).toBeLessThanOrEqual(5 * DAY + 30 * MINUTE + MINUTE);
    }
    // Without jitter the delays are 1, 2, 4, 8, 16 then 30 minutes: 245 attempts.
    expect(simulateOutage(6 * DAY, () => 0).attempts).toBe(245);
    // At maximum jitter every delay is 20% shorter: 305 attempts.
    expect(simulateOutage(6 * DAY, () => 1).attempts).toBe(305);
  });
});
