// Hands outbox events to the process that handles them, at least once each. Every consumer has its
// own receipt per event. It claims the receipt first, so two processes never work on one event at
// the same time and a crash only delays it. Tenant code uses Outbox.
import {
  attempt,
  connect,
  fromCause,
  type DatabaseBinding,
  type DomainError,
} from "@tx-agent-kit/runtime";
import { and, asc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { Cause, Effect, Exit } from "effect";
import { nextAttemptAt } from "./retry";
import { domainEvents, eventDeliveries } from "./schema";

/** How many events are claimed together. */
const BATCH = 10;
/** How many batches a single drain pass may claim before yielding to the next cycle. */
export const MAX_DRAIN_BATCHES = 20;
/** How long a claimed event stays with the process that claimed it. */
const LEASE_MS = 60_000;

/** An event as its handler receives it. `attempts` counts this try. */
export type OutboxEvent = Pick<
  typeof domainEvents.$inferSelect,
  "id" | "tenantId" | "type" | "payload" | "traceContext" | "createdAt"
> &
  Pick<typeof eventDeliveries.$inferSelect, "attempts">;

export interface DeliveryOptions {
  /** Who handles these events. Each type of event has one consumer. */
  readonly consumer: "worker" | "temporal";
  readonly types: readonly string[];
  /** Only this tenant's events. */
  readonly tenantId?: string;
  /** How many events to handle side by side. One keeps them in order. */
  readonly atOnce: number;
  /** Maximum number of batches to claim in one drain pass. Defaults to `MAX_DRAIN_BATCHES`. */
  readonly maxBatches?: number;
  /** Must be safe to run twice for one event. */
  readonly handle: (event: OutboxEvent) => Effect.Effect<void, DomainError>;
  /** `gaveUp` is true when the event will not be tried again. */
  readonly onFailure?: (
    event: OutboxEvent,
    error: DomainError,
    gaveUp: boolean,
  ) => Effect.Effect<void>;
}

export interface DeliveryResult {
  readonly delivered: number;
  readonly failed: number;
}

/** A new event has no receipt yet. It is due from the moment it happened, so the oldest goes first. */
const addReceipts = (
  database: DatabaseBinding,
  { consumer, types }: DeliveryOptions,
) => {
  const db = connect(database);
  return attempt(() =>
    db
      .insert(eventDeliveries)
      .select(
        db
          .select({
            id: sql<string>`${domainEvents.tenantId} || ${`:${consumer}:`} || ${domainEvents.id}`.as(
              "id",
            ),
            tenantId: domainEvents.tenantId,
            eventId: domainEvents.id,
            consumer: sql<string>`${consumer}`.as("consumer"),
            nextAttemptAt: domainEvents.createdAt,
          })
          .from(domainEvents)
          .where(
            and(
              isNull(domainEvents.publishedAt),
              inArray(domainEvents.type, [...types]),
            ),
          ),
      )
      .onConflictDoNothing(),
  );
};

const claimBatch = (
  database: DatabaseBinding,
  { consumer, types, tenantId }: DeliveryOptions,
  claimToken: string,
) => {
  const db = connect(database);
  const now = Date.now();
  const due = db.$with("due").as(
    db
      .select({
        receiptId: eventDeliveries.id.as("receipt_id"),
        id: domainEvents.id,
        tenantId: domainEvents.tenantId,
        type: domainEvents.type,
        payload: domainEvents.payload,
        traceContext: domainEvents.traceContext,
        createdAt: domainEvents.createdAt,
      })
      .from(eventDeliveries)
      .innerJoin(
        domainEvents,
        and(
          eq(domainEvents.id, eventDeliveries.eventId),
          eq(domainEvents.tenantId, eventDeliveries.tenantId),
        ),
      )
      .where(
        and(
          eq(eventDeliveries.consumer, consumer),
          eq(eventDeliveries.status, "pending"),
          // During a deployment, a newer process may have added receipts for types only it knows.
          inArray(domainEvents.type, [...types]),
          lte(eventDeliveries.nextAttemptAt, now),
          or(
            isNull(eventDeliveries.leaseUntil),
            lte(eventDeliveries.leaseUntil, now),
          ),
          tenantId === undefined
            ? undefined
            : eq(eventDeliveries.tenantId, tenantId),
        ),
      )
      .orderBy(asc(eventDeliveries.nextAttemptAt), asc(eventDeliveries.id))
      .limit(BATCH)
      // Another process may be claiming too. It takes other events instead of waiting for these.
      .for("update", { of: eventDeliveries, skipLocked: true }),
  );
  return attempt(() =>
    db
      .with(due)
      .update(eventDeliveries)
      .set({
        attempts: sql`${eventDeliveries.attempts} + 1`,
        leaseUntil: now + LEASE_MS,
        claimToken,
      })
      .from(due)
      .where(eq(eventDeliveries.id, due.receiptId))
      .returning({
        receiptId: due.receiptId,
        id: due.id,
        tenantId: due.tenantId,
        type: due.type,
        payload: due.payload,
        traceContext: due.traceContext,
        createdAt: due.createdAt,
        attempts: eventDeliveries.attempts,
      }),
  ).pipe(
    // Postgres returns updated rows in any order.
    Effect.map((events) =>
      [...events].sort((a, b) => a.createdAt - b.createdAt),
    ),
  );
};

type ClaimedEvent = OutboxEvent & { readonly receiptId: string };

const accept = (database: DatabaseBinding, event: ClaimedEvent) => {
  const db = connect(database);
  const now = Date.now();
  return attempt(() =>
    db.batch([
      db
        .update(eventDeliveries)
        .set({
          status: "accepted",
          acceptedAt: now,
          leaseUntil: null,
          claimToken: null,
        })
        .where(eq(eventDeliveries.id, event.receiptId)),
      db
        .update(domainEvents)
        .set({ publishedAt: now })
        .where(eq(domainEvents.id, event.id)),
    ]),
  );
};

/** Plans the next try, or gives up. True when it gave up. */
const giveBack = (
  database: DatabaseBinding,
  event: ClaimedEvent,
  claimToken: string,
) => {
  const now = Date.now();
  const next = nextAttemptAt(event, now);
  return attempt(() =>
    connect(database)
      .update(eventDeliveries)
      .set({
        status: next === null ? "dead" : "pending",
        nextAttemptAt: next ?? now,
        leaseUntil: null,
        claimToken: null,
      })
      .where(
        and(
          eq(eventDeliveries.id, event.receiptId),
          // Another process may have it by now, or may even have delivered it.
          eq(eventDeliveries.claimToken, claimToken),
        ),
      )
      .returning({ id: eventDeliveries.id }),
  ).pipe(Effect.map((rows) => next === null && rows.length > 0));
};

/**
 * Hands over every waiting event. A failed one is tried again later, for five days. Interrupting it
 * finishes the events it has already claimed, which nobody else could take for a minute.
 */
export const deliverEvents = (
  database: DatabaseBinding,
  options: DeliveryOptions,
): Effect.Effect<DeliveryResult, DomainError> =>
  Effect.gen(function* () {
    const claimToken = crypto.randomUUID();
    const deliver = (event: ClaimedEvent) =>
      Effect.gen(function* () {
        const handled = yield* Effect.exit(options.handle(event));
        if (Exit.isSuccess(handled)) {
          yield* accept(database, event);
          return true;
        }
        const gaveUp = yield* giveBack(database, event, claimToken);
        yield* options.onFailure?.(
          event,
          fromCause(Cause.squash(handled.cause)),
          gaveUp,
        ) ?? Effect.void;
        return false;
      });
    const deliverBatch = claimBatch(database, options, claimToken).pipe(
      Effect.flatMap((events) =>
        Effect.forEach(events, deliver, { concurrency: options.atOnce }),
      ),
      Effect.uninterruptible,
    );

    yield* addReceipts(database, options);
    const maxBatches = Math.max(1, options.maxBatches ?? MAX_DRAIN_BATCHES);
    let delivered = 0;
    let failed = 0;
    let claimed = BATCH;
    for (
      let batchIndex = 0;
      batchIndex < maxBatches && claimed === BATCH;
      batchIndex += 1
    ) {
      const outcomes = yield* deliverBatch;
      claimed = outcomes.length;
      const deliveredInBatch = outcomes.filter((worked) => worked).length;
      const failedInBatch = outcomes.filter((worked) => !worked).length;
      delivered += deliveredInBatch;
      failed += failedInBatch;
      if (deliveredInBatch === 0 && failedInBatch > 0) {
        yield* Effect.logWarning(
          "Outbox delivery circuit-breaking after full-batch failure",
        );
        break;
      }
    }
    return { delivered, failed };
  });
