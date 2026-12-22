// Queries across every tenant in one database, for the maintenance jobs. Tenant code uses Outbox.
import {
  nativeEventTypes,
  type DatabaseClient,
} from "@tx-agent-kit/runtime";
import {
  and,
  eq,
  exists,
  inArray,
  isNull,
  lt,
  lte,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { domainEvents, eventDeliveries } from "./schema.internal";

/**
 * The time from which the worker has left an event of these types waiting, or `now` when none
 * waits. Events that were given up on, or whose next try is still to come, do not count.
 */
export const waitingSinceQuery = (
  db: DatabaseClient,
  types: readonly string[],
  now: number,
) =>
  db
    .select({
      since:
        sql`coalesce(min(greatest(${domainEvents.createdAt}, ${eventDeliveries.nextAttemptAt})), ${now})`.mapWith(
          Number,
        ),
    })
    .from(domainEvents)
    .leftJoin(
      eventDeliveries,
      and(
        eq(eventDeliveries.tenantId, domainEvents.tenantId),
        eq(eventDeliveries.eventId, domainEvents.id),
        eq(eventDeliveries.consumer, "worker"),
      ),
    )
    .where(
      and(
        isNull(domainEvents.publishedAt),
        inArray(domainEvents.type, [...types]),
        or(
          isNull(eventDeliveries.id),
          and(
            eq(eventDeliveries.status, "pending"),
            lte(eventDeliveries.nextAttemptAt, now),
          ),
        ),
      ),
    );

/** Deletes events and deliveries finished before `before`. Run the queries in one batch, in order. */
export const pruneEventQueries = (db: DatabaseClient, before: number) =>
  [
    db.delete(domainEvents).where(
      and(
        inArray(domainEvents.type, [...nativeEventTypes]),
        exists(
          db
            .select({ found: sql`1` })
            .from(eventDeliveries)
            .where(
              and(
                eq(eventDeliveries.eventId, domainEvents.id),
                eq(eventDeliveries.tenantId, domainEvents.tenantId),
                eq(eventDeliveries.consumer, "temporal"),
                eq(eventDeliveries.status, "accepted"),
                lt(eventDeliveries.acceptedAt, before),
              ),
            ),
        ),
      ),
    ),
    db
      .delete(eventDeliveries)
      .where(
        and(
          eq(eventDeliveries.status, "accepted"),
          lt(eventDeliveries.acceptedAt, before),
        ),
      ),
    db
      .delete(domainEvents)
      .where(
        and(
          lt(domainEvents.publishedAt, before),
          notInArray(domainEvents.type, [...nativeEventTypes]),
        ),
      ),
  ] as const;
