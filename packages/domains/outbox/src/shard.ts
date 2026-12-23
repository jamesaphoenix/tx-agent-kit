// Queries across every tenant in one database, for the maintenance jobs. Tenant code uses Outbox.
import type { DatabaseClient } from "@tx-agent-kit/runtime";
import { and, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { domainEvents, eventDeliveries } from "./schema";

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

/** Deletes what was delivered before `before`. Failed events stay, so that they can be replayed. */
export const pruneEventQueries = (db: DatabaseClient, before: number) =>
  [
    db.delete(eventDeliveries).where(lt(eventDeliveries.acceptedAt, before)),
    db.delete(domainEvents).where(lt(domainEvents.publishedAt, before)),
  ] as const;
