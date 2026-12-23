import type { DomainError } from "@tx-agent-kit/runtime";
import { Effect, Exit, Queue, type Duration } from "effect";

const FAILED_RUNS_BEFORE_ALERT = 5;

/**
 * Makes steps that never fail, because their next run is the retry. A failed run is a warning. The
 * fifth in a row is an error, so that Sentry hears of it, and again only after a run has worked.
 */
export const repeatedSteps = (database: string) => {
  const failedRuns = new Map<string, number>();
  return <A>(
    step: string,
    // A function, because many programs read the clock when they are built.
    work: () => Effect.Effect<A, DomainError>,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(Effect.suspend(work));
      if (Exit.isSuccess(exit)) {
        failedRuns.delete(step);
        return;
      }
      const failures = (failedRuns.get(step) ?? 0) + 1;
      failedRuns.set(step, failures);
      yield* (failures === FAILED_RUNS_BEFORE_ALERT
        ? Effect.logError("A background step failed five times in a row", exit.cause)
        : Effect.logWarning("A background step failed", exit.cause)
      ).pipe(Effect.annotateLogs({ step, database, failures }));
    });
};

export const every = (
  interval: Duration.Input,
  work: Effect.Effect<void>,
): Effect.Effect<never> =>
  work.pipe(Effect.andThen(Effect.sleep(interval)), Effect.forever);

/** Repeats `work` after every wake-up, and after `interval` when none comes. */
export const onWakeOrEvery = (
  interval: Duration.Input,
  wake: Queue.Dequeue<void>,
  work: Effect.Effect<void>,
): Effect.Effect<never> =>
  work.pipe(
    Effect.andThen(Effect.timeoutOption(Queue.take(wake), interval)),
    Effect.forever,
  );
