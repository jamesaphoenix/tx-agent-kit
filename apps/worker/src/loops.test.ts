import { expect, it } from "@effect/vitest";
import { failure } from "@tx-agent-kit/runtime";
import { Effect, Latch, Logger, Queue, References } from "effect";
import { TestClock } from "effect/testing";
import { every, onWakeOrEvery, repeatedSteps } from "./loops";

/** Lets the loops run until all of them wait. */
const settle = TestClock.adjust(0);

/** Runs `program`, and returns the level and the step of everything that it logged. */
const logOf = (program: Effect.Effect<void>) =>
  Effect.gen(function* () {
    const entries: [level: string, step: string][] = [];
    const logger = Logger.make(({ logLevel, fiber }) => {
      entries.push([logLevel, String(fiber.getRef(References.CurrentLogAnnotations).step)]);
    });
    yield* Effect.provideService(program, Logger.CurrentLoggers, new Set([logger]));
    return entries;
  });

it.effect("logs an error when a step has failed five times in a row, and again only after it has worked", () =>
  Effect.gen(function* () {
    const step = repeatedSteps("shard-0");
    const fail = step("sweepCampaigns", () => Effect.fail(failure("unavailable", "No answer")));
    const work = step("sweepCampaigns", () => Effect.void);
    const levelsOf = (runs: number) =>
      Effect.map(logOf(Effect.replicateEffect(fail, runs, { discard: true })), (entries) =>
        entries.map(([level]) => level),
      );

    expect(yield* levelsOf(4)).toEqual(["Warn", "Warn", "Warn", "Warn"]);
    yield* work;
    expect(yield* levelsOf(5)).toEqual(["Warn", "Warn", "Warn", "Warn", "Error"]);
    expect(new Set(yield* levelsOf(10))).toEqual(new Set(["Warn"]));
    yield* work;
    expect(yield* levelsOf(5)).toEqual(["Warn", "Warn", "Warn", "Warn", "Error"]);
  }),
);

it.effect("counts the failures of each step on its own, and survives a bug in one", () =>
  Effect.gen(function* () {
    const step = repeatedSteps("shard-0");
    const broken = step("broken", () => {
      throw new Error("A bug");
    });
    const healthy = step("healthy", () => Effect.void);
    const entries = yield* logOf(
      Effect.replicateEffect(Effect.andThen(broken, healthy), 5, { discard: true }),
    );
    expect(entries).toHaveLength(5);
    expect(entries.at(-1)).toEqual(["Error", "broken"]);
  }),
);

it.effect("repeats work a fixed time after it has ended", () =>
  Effect.gen(function* () {
    let runs = 0;
    yield* every(
      "1 minute",
      Effect.sync(() => {
        runs++;
      }).pipe(Effect.andThen(Effect.sleep("10 seconds"))),
    ).pipe(Effect.forkScoped);
    yield* settle;
    expect(runs).toBe(1);
    yield* TestClock.adjust("69 seconds");
    expect(runs).toBe(1);
    yield* TestClock.adjust("1 second");
    expect(runs).toBe(2);
  }),
);

it.effect("repeats work after a wake-up, and after the interval when none comes", () =>
  Effect.gen(function* () {
    let runs = 0;
    const wake = yield* Queue.sliding<void>(1);
    const canEnd = yield* Latch.make(true);
    yield* onWakeOrEvery(
      "1 minute",
      wake,
      Effect.sync(() => {
        runs++;
      }).pipe(Effect.andThen(canEnd.await)),
    ).pipe(Effect.forkScoped);
    yield* settle;
    expect(runs).toBe(1);

    yield* TestClock.adjust("59 seconds");
    expect(runs).toBe(1);
    yield* TestClock.adjust("1 second");
    expect(runs).toBe(2);

    // The first wake-up starts a run. The others come during it, and one more run covers them all.
    yield* canEnd.close;
    yield* Queue.offer(wake, undefined);
    yield* settle;
    expect(runs).toBe(3);
    yield* Queue.offer(wake, undefined);
    yield* Queue.offer(wake, undefined);
    yield* canEnd.open;
    yield* settle;
    expect(runs).toBe(4);
  }),
);
