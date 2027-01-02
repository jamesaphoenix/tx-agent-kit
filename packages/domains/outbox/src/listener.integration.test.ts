import { attempt, connect, run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { workerContext } from "@tx-agent-kit/testing";
import { sql, TransactionRollbackError } from "drizzle-orm";
import { Effect, Queue } from "effect";
import { Client } from "pg";
import { expect, it, vi } from "vitest";
import { listenForEvents } from "./listener";
import { domainEvents } from "./schema";
import { createDomainEventsFactory } from "./testing";

const db = connect(env.SHARD_0);
const newEvent = () =>
  createDomainEventsFactory(workerContext, { id: crypto.randomUUID(), tenantId: "tenant" });

/** Ends the connection of the listener from the server's side. */
const cutOff = attempt(() =>
  db.execute(
    sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE query LIKE 'LISTEN %' AND datname = current_database()`,
  ),
);

/** Listens during the test. `woken` waits for the next call, `quiet` checks that none comes. */
const listening = <E>(
  test: (calls: {
    readonly woken: Effect.Effect<void>;
    readonly quiet: Effect.Effect<void>;
  }) => Effect.Effect<void, E>,
) =>
  run(
    Effect.gen(function* () {
      const calls = yield* Queue.unbounded<void>();
      yield* listenForEvents(env.SHARD_0, () => {
        Queue.offerUnsafe(calls, undefined);
      }).pipe(Effect.forkScoped);
      const woken = Queue.take(calls);
      yield* woken; // It is connected.
      yield* test({
        woken,
        quiet: Effect.gen(function* () {
          yield* Effect.sleep("300 millis");
          expect(yield* Queue.size(calls)).toBe(0);
        }),
      });
    }).pipe(Effect.scoped),
  );

it("wakes the worker once a transaction with an event commits, and not when it is rolled back", async () => {
  await listening(({ woken, quiet }) =>
    Effect.gen(function* () {
      yield* attempt(() =>
        expect(
          db.transaction(async (transaction) => {
            await transaction.insert(domainEvents).values(newEvent());
            transaction.rollback();
          }),
        ).rejects.toThrow(TransactionRollbackError),
      );
      yield* quiet;

      yield* attempt(() => db.insert(domainEvents).values(newEvent()));
      yield* woken;
      yield* quiet;
    }),
  );
});

it("connects again after it lost its connection, and wakes the worker for what it missed", async () => {
  let wakeups = 0;
  await listening(({ woken, quiet }) =>
    Effect.gen(function* () {
      yield* cutOff;
      yield* quiet;
      yield* attempt(() => db.insert(domainEvents).values(newEvent()));
      yield* woken;
      wakeups += 1;

      yield* attempt(() => db.insert(domainEvents).values(newEvent()));
      yield* woken;
      wakeups += 1;
    }),
  );
  expect(wakeups).toBe(2);
});

it("says why its connection did not close", async () => {
  const print = vi.spyOn(console, "warn").mockReturnValue(undefined);
  vi.spyOn(Client.prototype, "end").mockRejectedValueOnce(new Error("The socket is stuck"));
  await listening(() => Effect.void);
  await run(cutOff);
  expect(print.mock.calls).toEqual([
    [expect.stringMatching(/The outbox listener did not close.*The socket is stuck/)],
  ]);
});
