const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/**
 * When to try a failed event again, or null to give up.
 *
 * A service that handles events, such as a self-hosted Temporal, can be down for days. So an event
 * is tried for five days from when it happened, however many tries that takes. The first wait is a
 * minute, because the worker looks for due events no more often than that, and each wait doubles up
 * to half an hour, so that an event goes out soon after the service is back. Up to a fifth of each
 * wait is left out at random, or a backlog would come back all at once.
 */
export const nextAttemptAt = (
  event: { readonly attempts: number; readonly createdAt: number },
  now: number,
  random = Math.random(),
): number | null => {
  if (now - event.createdAt >= 5 * DAY_MS) return null;
  const wait = Math.min(
    30 * MINUTE_MS,
    MINUTE_MS * 2 ** Math.max(0, event.attempts - 1),
  );
  return now + Math.floor(wait * (1 - 0.2 * random));
};
