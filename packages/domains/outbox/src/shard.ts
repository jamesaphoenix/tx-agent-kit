// Queries across every tenant in one database, for the maintenance jobs. Tenant code uses Outbox.
import {
  nativeEventTypes,
  type DatabaseClient,
} from "@tx-agent-kit/runtime";
import { and, eq, exists, inArray, lt, notInArray, sql } from "drizzle-orm";
import { domainEvents, eventDeliveries } from "./schema.internal";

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
