import { expect, it } from "@effect/vitest";
import { failure } from "@tx-agent-kit/runtime";
import { TEST_SENTRY_DSN, sentryReports } from "@tx-agent-kit/testing";
import { Effect, Latch, Queue } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, vi } from "vitest";
import { every, onWakeOrEvery, repeatedSteps } from "./loops";

/** Lets the loops run until all of them wait. */
const settle = TestClock.adjust(0);

afterEach(() => {
  vi.restoreAllMocks();
});

it.effect("tells Sentry once that a step has failed five times in a row, and again only after it has worked", () =>
  Effect.gen(function* () {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response());
    const step = repeatedSteps(
      { ENVIRONMENT: "staging", SENTRY_DSN: TEST_SENTRY_DSN },
      "shard-0",
    );
    const fail = step("sweepCampaigns", () =>
      Effect.fail(failure("unavailable", "person@example.test is unknown")),
    );
    const work = step("sweepCampaigns", () => Effect.void);
    const reportsAfter = (runs: number) =>
      Effect.replicateEffect(fail, runs, { discard: true }).pipe(
        Effect.map(() => sentryReports(fetch.mock.calls)),
      );

    expect(yield* reportsAfter(4)).toEqual([]);
    yield* work;
    expect(yield* reportsAfter(4)).toEqual([]);
    const report = {
      type: "WorkerStepFailed",
      value: "sweepCampaigns failed five times in a row",
      environment: "staging",
      tags: { step: "sweepCampaigns", code: "unavailable" },
    };
    expect(yield* reportsAfter(1)).toEqual([report]);
    expect(yield* reportsAfter(10)).toEqual([report]);
    yield* work;
    expect(yield* reportsAfter(5)).toEqual([report, report]);
    expect(JSON.stringify(fetch.mock.calls)).not.toContain("person@");
  }),
);

it.effect("counts the failures of each step on its own, and survives a bug in one", () =>
  Effect.gen(function* () {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response());
    const step = repeatedSteps({ SENTRY_DSN: TEST_SENTRY_DSN }, "shard-0");
    const broken = step("broken", () => {
      throw new Error("A bug");
    });
    const healthy = step("healthy", () => Effect.void);
    yield* Effect.replicateEffect(Effect.andThen(broken, healthy), 5);
    expect(
      sentryReports(fetch.mock.calls).map(({ tags }) => tags),
    ).toEqual([{ step: "broken", code: "unavailable" }]);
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
