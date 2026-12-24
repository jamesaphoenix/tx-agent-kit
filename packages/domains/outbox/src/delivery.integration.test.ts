import { connect, failure, run, type DomainError } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { workerContext } from "@tx-agent-kit/testing";
import { eq } from "drizzle-orm";
import { Effect, Fiber } from "effect";
import { expect, it, vi } from "vitest";
import {
  deliverEvents,
  MAX_DRAIN_BATCHES,
  type DeliveryOptions,
  type OutboxEvent,
} from "./delivery";
import { domainEvents, eventDeliveries } from "./schema";
import { createDomainEventsFactory } from "./testing";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Events of a type no other test uses, so tests can share one database. */
const outbox = () => {
  const db = connect(env.SHARD_0);
  const type = `test.${crypto.randomUUID()}`;
  const add = async (
    options: { tenantId?: string; age?: number; publishedAt?: number } = {},
  ) => {
    const event = createDomainEventsFactory(workerContext, {
      id: crypto.randomUUID(),
      tenantId: options.tenantId ?? "tenant",
      type,
      createdAt: Date.now() - (options.age ?? 0),
      publishedAt: options.publishedAt ?? null,
    });
    await db.insert(domainEvents).values(event);
    return event.id;
  };
  const delivery = (options: Partial<DeliveryOptions> = {}) =>
    deliverEvents(env.SHARD_0, {
      consumer: "worker",
      types: [type],
      atOnce: 1,
      handle: () => Effect.void,
      ...options,
    });
  const deliver = (options?: Partial<DeliveryOptions>) =>
    run(delivery(options));
  const receipt = async (eventId: string) => {
    const [row] = await db
      .select()
      .from(eventDeliveries)
      .where(eq(eventDeliveries.eventId, eventId));
    return row;
  };
  const published = async (eventId: string) => {
    const [row] = await db
      .select()
      .from(domainEvents)
      .where(eq(domainEvents.id, eventId));
    return row.publishedAt !== null;
  };
  /** As if this much time had passed since the event was last claimed or tried. */
  const wait = async (eventId: string, ms: number) => {
    const { leaseUntil, nextAttemptAt } = await receipt(eventId);
    await db
      .update(eventDeliveries)
      .set({
        leaseUntil: leaseUntil === null ? null : leaseUntil - ms,
        nextAttemptAt: nextAttemptAt - ms,
      })
      .where(eq(eventDeliveries.eventId, eventId));
  };
  return { add, delivery, deliver, receipt, published, wait };
};

/** Collects what a handler was given. */
const recorder = () => {
  const seen: string[] = [];
  return {
    seen,
    handle: (event: OutboxEvent) =>
      Effect.sync(() => {
        seen.push(event.id);
      }),
  };
};

const refuse = () => Effect.fail(failure("unavailable", "Not now"));

/** A handler that waits until the test lets it go on. */
const gate = <A, E>(then: Effect.Effect<A, E>) => {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  let reached = () => {};
  const waiting = new Promise<void>((resolve) => {
    reached = resolve;
  });
  return {
    open,
    waiting,
    handle: () =>
      Effect.promise(() => {
        reached();
        return opened;
      }).pipe(Effect.andThen(then)),
  };
};

it("hands over every waiting event once, oldest first, and marks it published", async () => {
  const { add, deliver, published } = outbox();
  const ages = Array.from({ length: 25 }, (_, index) => index);
  const ids = new Map<number, string>();
  // Written in another order than they happened.
  for (const age of [...ages.slice(12), ...ages.slice(0, 12)])
    ids.set(age, await add({ age: age * 1000 }));
  const { seen, handle } = recorder();

  expect(await deliver({ handle })).toEqual({ delivered: 25, failed: 0 });
  expect(seen).toEqual([...ages].reverse().map((age) => ids.get(age)));
  expect(await published(seen[0])).toBe(true);

  expect(await deliver({ handle })).toEqual({ delivered: 0, failed: 0 });
  expect(seen).toHaveLength(25);
});

it("leaves events alone that are already published", async () => {
  const { add, deliver } = outbox();
  await add({ publishedAt: Date.now() });
  expect(await deliver()).toEqual({ delivered: 0, failed: 0 });
});

it("leaves an event to the process that knows its type", async () => {
  const newer = outbox();
  const unknown = await newer.add();
  // The newer process has seen its event, and failed to handle it.
  await newer.deliver({ handle: refuse });
  await newer.wait(unknown, MINUTE);

  const older = outbox();
  const known = await older.add();
  const { seen, handle } = recorder();
  expect(await older.deliver({ handle })).toEqual({ delivered: 1, failed: 0 });
  expect(seen).toEqual([known]);
});

it("gives the handler the event itself", async () => {
  const { add, deliver } = outbox();
  const id = await add({ tenantId: "someone" });
  const events: OutboxEvent[] = [];
  await deliver({
    handle: (event) => Effect.sync(() => events.push(event)),
  });
  expect(events).toMatchObject([
    { id, tenantId: "someone", payload: {}, attempts: 1 },
  ]);
});

it("never gives one event to two processes at the same time", async () => {
  const { add, deliver } = outbox();
  for (let event = 0; event < 40; event++) await add();
  const { seen, handle } = recorder();
  const slowly = (event: OutboxEvent) =>
    handle(event).pipe(Effect.andThen(Effect.sleep("5 millis")));

  const results = await Promise.all(
    [1, 2, 3].map(() => deliver({ atOnce: 10, handle: slowly })),
  );
  expect(results.reduce((sum, { delivered }) => sum + delivered, 0)).toBe(40);
  expect(new Set(seen).size).toBe(40);
  expect(seen).toHaveLength(40);
});

it("gives an event to another process a minute after the first one went quiet", async () => {
  const { add, deliver, receipt, wait } = outbox();
  const id = await add({ age: 5 * DAY });
  const lost = gate(refuse());
  const gaveUp: boolean[] = [];
  const first = deliver({
    handle: lost.handle,
    onFailure: (_event, _error, given) =>
      Effect.sync(() => {
        gaveUp.push(given);
      }),
  });
  await lost.waiting;

  const { seen, handle } = recorder();
  await wait(id, MINUTE - 5_000);
  expect(await deliver({ handle })).toEqual({ delivered: 0, failed: 0 });
  await wait(id, 5_000);
  expect(await deliver({ handle })).toEqual({ delivered: 1, failed: 0 });
  expect(seen).toEqual([id]);

  // The first process comes back with a failure. The event is delivered, so nothing changes.
  lost.open();
  expect(await first).toEqual({ delivered: 0, failed: 1 });
  expect(gaveUp).toEqual([false]);
  expect(await receipt(id)).toMatchObject({ status: "accepted", attempts: 2 });
});

it("tries a failed event again later, and not at once", async () => {
  const { add, deliver, published, receipt, wait } = outbox();
  const failing = await add({ age: MINUTE });
  const working = await add();
  const failures: { id: string; code: DomainError["code"]; gaveUp: boolean }[] =
    [];
  const { seen, handle } = recorder();

  expect(
    await deliver({
      handle: (event) => (event.id === failing ? refuse() : handle(event)),
      onFailure: (event, { code }, gaveUp) =>
        Effect.sync(() => {
          failures.push({ id: event.id, code, gaveUp });
        }),
    }),
  ).toEqual({ delivered: 1, failed: 1 });
  expect(seen).toEqual([working]);
  expect(failures).toEqual([
    { id: failing, code: "unavailable", gaveUp: false },
  ]);
  expect(await published(failing)).toBe(false);

  expect(await deliver({ handle })).toEqual({ delivered: 0, failed: 0 });
  await wait(failing, MINUTE);
  expect(await deliver({ handle })).toEqual({ delivered: 1, failed: 0 });
  expect(seen).toEqual([working, failing]);
  expect(await receipt(failing)).toMatchObject({
    status: "accepted",
    attempts: 2,
  });
});

it("gives up on an event that still fails after five days, and says so once", async () => {
  const { add, deliver, published, receipt } = outbox();
  const old = await add({ age: 5 * DAY + 1000 });
  const younger = await add({ age: 5 * DAY - MINUTE });
  const onFailure = vi.fn(() => Effect.void);

  expect(await deliver({ handle: refuse, onFailure })).toEqual({
    delivered: 0,
    failed: 2,
  });
  expect(onFailure.mock.calls).toMatchObject([
    [{ id: old }, { code: "unavailable" }, true],
    [{ id: younger }, { code: "unavailable" }, false],
  ]);
  expect(await receipt(old)).toMatchObject({ status: "dead", attempts: 1 });
  expect(await receipt(younger)).toMatchObject({ status: "pending" });
  expect(await published(old)).toBe(false);

  expect(await deliver({ handle: refuse, onFailure })).toEqual({
    delivered: 0,
    failed: 0,
  });
  expect(onFailure).toHaveBeenCalledTimes(2);
});

it("counts a handler that breaks as a failure, and goes on with the next event", async () => {
  const { add, deliver, receipt } = outbox();
  const broken = await add({ age: 1000 });
  await add();
  const failures: string[] = [];
  expect(
    await deliver({
      handle: (event) =>
        Effect.sync(() => {
          if (event.id === broken) throw new TypeError("A bug");
        }),
      onFailure: (event, error) =>
        Effect.sync(() => {
          failures.push(`${event.id}: ${error.code}`);
        }),
    }),
  ).toEqual({ delivered: 1, failed: 1 });
  expect(failures).toEqual([`${broken}: unavailable`]);
  expect(await receipt(broken)).toMatchObject({ status: "pending" });
});

it("takes the events of one tenant when asked to", async () => {
  const { add, deliver } = outbox();
  await add({ tenantId: "other" });
  const mine = await add({ tenantId: "mine" });
  const { seen, handle } = recorder();
  expect(await deliver({ tenantId: "mine", handle })).toEqual({
    delivered: 1,
    failed: 0,
  });
  expect(seen).toEqual([mine]);
  expect(await deliver({ handle })).toEqual({ delivered: 1, failed: 0 });
});

it("finishes what it has claimed when it is interrupted, and claims nothing more", async () => {
  const { add, delivery, deliver } = outbox();
  for (let event = 0; event < 15; event++) await add();
  const { seen, handle } = recorder();
  const { open, waiting, handle: hold } = gate(Effect.void);
  const running = Effect.runFork(
    delivery({ handle: (event) => Effect.andThen(hold(), handle(event)) }),
  );
  await waiting;
  const stopped = Effect.runPromise(Fiber.interrupt(running));
  open();
  await stopped;
  // Nobody else could take the first ten for a minute.
  expect(seen).toHaveLength(10);
  expect(await deliver({ handle })).toEqual({ delivered: 5, failed: 0 });
});

it("caps the number of batches claimed per drain pass", async () => {
  expect(MAX_DRAIN_BATCHES).toBe(20);
  const { add, deliver } = outbox();
  for (let event = 0; event < 25; event++) await add({ age: (25 - event) * 1000 });
  const { seen, handle } = recorder();

  expect(await deliver({ handle, maxBatches: 2 })).toEqual({
    delivered: 20,
    failed: 0,
  });
  expect(seen).toHaveLength(20);

  expect(await deliver({ handle, maxBatches: 2 })).toEqual({
    delivered: 5,
    failed: 0,
  });
  expect(seen).toHaveLength(25);
});

it("circuit-breaks after a full-batch delivery failure instead of claiming remaining batches", async () => {
  const { add, deliver } = outbox();
  for (let event = 0; event < 15; event++) await add({ age: (15 - event) * 1000 });
  const onFailure = vi.fn(() => Effect.void);

  expect(await deliver({ handle: refuse, onFailure, maxBatches: 5 })).toEqual({
    delivered: 0,
    failed: 10,
  });
  expect(onFailure).toHaveBeenCalledTimes(10);

  // The remaining 5 events were not claimed during the failing pass.
  const { seen, handle } = recorder();
  expect(await deliver({ handle })).toEqual({ delivered: 5, failed: 0 });
  expect(seen).toHaveLength(5);
});
