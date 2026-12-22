import {
  captureServerException,
  fromCause,
  type DomainError,
  type SentryConfig,
} from "@tx-agent-kit/runtime";
import { Cause, Effect, Exit, Queue, type Duration } from "effect";

const FAILED_RUNS_BEFORE_REPORT = 5;

/**
 * Makes steps that never fail, because their next run is the retry. A failed run is logged. Sentry
 * hears of a step once, when five runs in a row have failed, and again only after one has worked.
 */
export const repeatedSteps = (config: SentryConfig, database: string) => {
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
      const { code } = fromCause(Cause.squash(exit.cause));
      const failures = (failedRuns.get(step) ?? 0) + 1;
      failedRuns.set(step, failures);
      yield* Effect.logWarning("A background step failed", exit.cause).pipe(
        Effect.annotateLogs({ step, database, failures, "error.code": code }),
      );
      if (failures === FAILED_RUNS_BEFORE_REPORT)
        yield* Effect.promise(() =>
          captureServerException(config, {
            errorType: "WorkerStepFailed",
            message: `${step} failed five times in a row`,
            tags: { step, code },
          }),
        );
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
