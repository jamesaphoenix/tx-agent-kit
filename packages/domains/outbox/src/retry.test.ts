import { expect, it } from "vitest";
import { nextAttemptAt } from "./retry";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const waitAfter = (attempts: number, random?: number) => {
  const next = nextAttemptAt({ attempts, createdAt: 0 }, 0, random);
  if (next === null) throw new Error("Gave up on a new event");
  return next;
};

it("waits a minute, then twice as long each time, up to half an hour", () => {
  expect(
    [1, 2, 3, 4, 5, 6, 7, 300, 5000].map(
      (attempts) => waitAfter(attempts, 0) / MINUTE,
    ),
  ).toEqual([1, 2, 4, 8, 16, 30, 30, 30, 30]);
});

it("leaves out up to a fifth of each wait, so a backlog does not come back all at once", () => {
  expect(waitAfter(1, 1)).toBe(0.8 * MINUTE);
  expect(waitAfter(6, 0.5)).toBe(27 * MINUTE);
  const waits = new Set(Array.from({ length: 20 }, () => waitAfter(6)));
  expect(waits.size).toBeGreaterThan(1);
});

it("gives up five days after the event, however many tries that took", () => {
  const createdAt = 1_000_000;
  const lastTry = createdAt + 5 * DAY - 1;
  expect(nextAttemptAt({ attempts: 500, createdAt }, lastTry, 0)).toBe(
    lastTry + 30 * MINUTE,
  );
  expect(nextAttemptAt({ attempts: 1, createdAt }, lastTry + 1)).toBeNull();
});

/** Tries an event at time 0 while the service that handles it is down. The worker looks every minute. */
const duringOutage = (length: number, random: number) => {
  let now = 0;
  for (let attempts = 1; ; attempts++) {
    if (now >= length) return { delivered: true, now };
    const next = nextAttemptAt({ attempts, createdAt: 0 }, now, random);
    if (next === null) return { delivered: false, now };
    now = Math.ceil(next / MINUTE) * MINUTE;
  }
};

it.each([0, 0.5, 1])(
  "delivers within half an hour of the end of an outage of up to five days (random %s)",
  (random) => {
    for (const outage of [DAY, 4 * DAY, 5 * DAY - 60 * MINUTE]) {
      const { delivered, now } = duringOutage(outage, random);
      expect(delivered).toBe(true);
      expect(now - outage).toBeLessThanOrEqual(31 * MINUTE);
    }
    const { delivered, now } = duringOutage(6 * DAY, random);
    expect(delivered).toBe(false);
    expect(now).toBeGreaterThanOrEqual(5 * DAY);
    expect(now).toBeLessThanOrEqual(5 * DAY + 31 * MINUTE);
  },
);
