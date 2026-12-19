import { backoffDelayMs, type BackoffPolicy } from "./resilience";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/**
 * Retry policy for failed Postgres outbox deliveries to Temporal.
 *
 * A self-hosted Temporal service can be down for days. Deliveries therefore
 * retry for five days measured from the event's creation, not for a fixed
 * number of claims, and are only then dead-lettered for explicit replay.
 *
 * - 1 minute initial delay: the recovery sweep runs every 60 seconds by
 *   default, so shorter delays would not retry any sooner.
 * - 30 minute cap: after Temporal recovers, a waiting delivery is retried
 *   within 30 minutes plus one sweep, well inside a job's deadline, while each
 *   waiting event costs about two failed RPCs an hour during an outage
 *   (roughly 245 to 305 attempts over the five days). The cap is about
 *   recovery latency, which does not depend on the window length.
 * - 20% jitter removed from each delay, so a backlog does not retry in lockstep.
 */
export const OUTBOX_RETRY = {
  policy: {
    initialDelayMs: MINUTE_MS,
    maxDelayMs: 30 * MINUTE_MS,
    multiplier: 2,
    jitterRatio: 0.2,
  },
  deadAfterMs: 5 * DAY_MS,
} as const satisfies { policy: BackoffPolicy; deadAfterMs: number };

/** Delay after failed delivery attempt `attempt` (1-based). */
export const outboxRetryDelayMs = (
  attempt: number,
  random: () => number = Math.random,
) => backoffDelayMs(OUTBOX_RETRY.policy, attempt, random);

export type DeliveryFailureOutcome =
  | { readonly status: "dead" }
  | { readonly status: "pending"; readonly nextAttemptAt: number };

/**
 * What to record after a failed delivery. Dead only once the window since the
 * event was created has elapsed, whatever the attempt count.
 */
export const deliveryFailureOutcome = (options: {
  readonly attempts: number;
  readonly createdAt: number;
  readonly now: number;
  readonly random?: () => number;
}): DeliveryFailureOutcome =>
  options.now - options.createdAt >= OUTBOX_RETRY.deadAfterMs
    ? { status: "dead" }
    : {
        status: "pending",
        nextAttemptAt:
          options.now + outboxRetryDelayMs(options.attempts, options.random),
      };
