import type { DatabaseClient, JsonObject } from "@tx-agent-kit/runtime";
import {
  currentTrace,
  Database,
  attempt,
  authDatabaseProvider,
  failure,
  required,
} from "@tx-agent-kit/runtime";
import { Filter, type ListQueryInput } from "@tx-agent-kit/query";
import {
  defineTableListQuery,
  runListQueryFrom,
} from "@tx-agent-kit/query/drizzle";
import { and, asc, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import {
  EventDeliveryListQuery,
  type DomainEventRecord,
  type EventDeliveryPublic,
} from "./api";
import { domainEvents, eventDeliveries } from "./schema.internal";

type CheckDtoParity<
  Dto,
  Row extends Dto,
  Omitted extends keyof Row = never,
> = [
  Exclude<keyof Row, Omitted> extends keyof Dto ? true : never,
  keyof Dto extends Exclude<keyof Row, Omitted> ? true : never,
];
const _outboxDtoParity: [
  CheckDtoParity<DomainEventRecord, typeof domainEvents.$inferSelect>,
  CheckDtoParity<
    EventDeliveryPublic,
    typeof eventDeliveries.$inferSelect,
    "claimToken"
  >,
] = [
  [true, true],
  [true, true],
];
void _outboxDtoParity;

const EventDeliveryTableQuery = defineTableListQuery(eventDeliveries, {
  name: EventDeliveryListQuery.name,
  id: eventDeliveries.id,
  defaultSort: EventDeliveryListQuery.defaultSort,
  sortable: {
    nextAttemptAt: eventDeliveries.nextAttemptAt,
    attempts: eventDeliveries.attempts,
    status: eventDeliveries.status,
    id: eventDeliveries.id,
  },
  filters: {
    status: {
      column: eventDeliveries.status,
      filter: Filter.enum(["pending", "accepted", "dead"]),
    },
    consumer: { column: eventDeliveries.consumer, filter: Filter.text() },
    eventId: { column: eventDeliveries.eventId, filter: Filter.text() },
  },
});

export const insertEventQuery = (
  db: DatabaseClient,
  event: typeof domainEvents.$inferInsert,
  options?: { readonly onConflictDoNothing?: boolean },
) =>
  options?.onConflictDoNothing
    ? db.insert(domainEvents).values(event).onConflictDoNothing()
    : db.insert(domainEvents).values(event);

const publicDeliveryColumns = {
  id: eventDeliveries.id,
  tenantId: eventDeliveries.tenantId,
  eventId: eventDeliveries.eventId,
  consumer: eventDeliveries.consumer,
  status: eventDeliveries.status,
  attempts: eventDeliveries.attempts,
  leaseUntil: eventDeliveries.leaseUntil,
  nextAttemptAt: eventDeliveries.nextAttemptAt,
  acceptedAt: eventDeliveries.acceptedAt,
};

export const eventRow = (
  tenantId: string,
  type: string,
  payload: JsonObject,
  id: string = crypto.randomUUID(),
) =>
  Effect.gen(function* () {
    return {
      id,
      tenantId,
      type,
      payload,
      createdAt: Date.now(),
      traceContext: yield* currentTrace,
    };
  });

export class Outbox extends Context.Service<Outbox>()("@tx-agent-kit/outbox/service/Outbox", {
  make: Effect.gen(function* () {
    const { tenantId, tenantClient: db } = yield* Database;
    return {
      get: (id: string) =>
        attempt(() =>
          db
            .select()
            .from(domainEvents)
            .where(
              and(eq(domainEvents.id, id), eq(domainEvents.tenantId, tenantId)),
            )
            .limit(1),
        ),
      listEvents: (limit = 100) =>
        attempt(() =>
          db
            .select()
            .from(domainEvents)
            .where(eq(domainEvents.tenantId, tenantId))
            .orderBy(
              sql`${domainEvents.publishedAt} is not null`,
              desc(domainEvents.createdAt),
            )
            .limit(limit),
        ),
      recordEvent: (row: typeof domainEvents.$inferInsert) =>
        attempt(() =>
          db
            .insert(domainEvents)
            .values({ ...row, tenantId })
            .onConflictDoNothing(),
        ).pipe(Effect.asVoid),
      pending: (
        before = Date.now(),
        limit = 50,
        types?: readonly string[],
      ) =>
        attempt(() =>
          db
            .select()
            .from(domainEvents)
            .where(
              and(
                eq(domainEvents.tenantId, tenantId),
                isNull(domainEvents.publishedAt),
                lt(domainEvents.createdAt, before),
                ...(types && types.length > 0
                  ? [inArray(domainEvents.type, [...types])]
                  : []),
              ),
            )
            .orderBy(asc(domainEvents.createdAt), asc(domainEvents.id))
            .limit(limit),
        ),
      published: (id: string) =>
        attempt(() =>
          db
            .update(domainEvents)
            .set({ publishedAt: Date.now() })
            .where(
              and(eq(domainEvents.id, id), eq(domainEvents.tenantId, tenantId)),
            ),
        ),
      deliveries: () =>
        attempt(() =>
          db
            .select(publicDeliveryColumns)
            .from(eventDeliveries)
            .where(
              and(
                eq(eventDeliveries.tenantId, tenantId),
                eq(eventDeliveries.consumer, "temporal"),
              ),
            )
            .orderBy(
              sql`CASE WHEN ${eventDeliveries.status}='dead' THEN 0 WHEN ${eventDeliveries.status}='pending' THEN 1 ELSE 2 END`,
              eventDeliveries.nextAttemptAt,
            )
            .limit(100),
        ),
      deliveriesPage: (
        input: ListQueryInput<typeof EventDeliveryListQuery> = {},
      ) =>
        runListQueryFrom(db, eventDeliveries, EventDeliveryTableQuery, input, {
          scopeKey: `tenant:${tenantId}:consumer:temporal`,
          where: [
            eq(eventDeliveries.tenantId, tenantId),
            eq(eventDeliveries.consumer, "temporal"),
          ],
          dialect: authDatabaseProvider,
          from: () =>
            db.select(publicDeliveryColumns).from(eventDeliveries),
        }).pipe(
          Effect.mapError((err) =>
            err._tag === "QueryError"
              ? failure("invalid", err.message)
              : failure("unavailable", err.message),
          ),
        ),
      replay: (eventId: string) =>
        Effect.gen(function* () {
          const [row] = yield* attempt(() =>
            db
              .select()
              .from(eventDeliveries)
              .where(
                and(
                  eq(eventDeliveries.tenantId, tenantId),
                  eq(eventDeliveries.eventId, eventId),
                  eq(eventDeliveries.consumer, "temporal"),
                ),
              )
              .limit(1),
          );
          const delivery = yield* required(row, "Native delivery not found");
          if (delivery.status !== "dead")
            return yield* failure("conflict", "Only dead deliveries can be replayed");
          yield* attempt(() =>
            db
              .update(eventDeliveries)
              .set({
                status: "pending",
                attempts: 0,
                nextAttemptAt: 0,
                leaseUntil: null,
                claimToken: null,
                acceptedAt: null,
              })
              .where(
                and(
                  eq(eventDeliveries.tenantId, tenantId),
                  eq(eventDeliveries.id, delivery.id),
                  eq(eventDeliveries.status, "dead"),
                ),
              ),
          );
          return { ok: true };
        }),
      delivery: (eventId: string, consumer: string) =>
        attempt(() =>
          db
            .select()
            .from(eventDeliveries)
            .where(
              and(
                eq(eventDeliveries.tenantId, tenantId),
                eq(eventDeliveries.eventId, eventId),
                eq(eventDeliveries.consumer, consumer),
              ),
            )
            .limit(1),
        ),
      deliveryFailed: (eventId: string, attempts: number) =>
        attempt(() =>
          db
            .insert(eventDeliveries)
            .values({
              id: `${tenantId}:temporal:${eventId}`,
              tenantId,
              eventId,
              consumer: "temporal",
              status: attempts >= 6 ? "dead" : "pending",
              attempts: Math.min(6, Math.max(1, attempts)),
              nextAttemptAt: Date.now() + 30000,
            })
            .onConflictDoUpdate({
              target: eventDeliveries.id,
              set: {
                status: sql`CASE WHEN ${eventDeliveries.attempts}+1 >= 6 OR ${attempts} >= 6 THEN 'dead' ELSE 'pending' END`,
                attempts: sql`${eventDeliveries.attempts}+1`,
                nextAttemptAt: Date.now() + 30000,
              },
              setWhere: sql`${eventDeliveries.tenantId} = ${tenantId} AND ${eventDeliveries.status} = 'pending'`,
            }),
        ),
      delivered: (eventId: string, consumer: string) =>
        attempt(() =>
          db
            .insert(eventDeliveries)
            .values({
              id: `${tenantId}:${consumer}:${eventId}`,
              tenantId,
              eventId,
              consumer,
              status: "accepted",
              acceptedAt: Date.now(),
            })
            .onConflictDoUpdate({
              target: eventDeliveries.id,
              set: {
                status: "accepted",
                acceptedAt: Date.now(),
                leaseUntil: null,
                claimToken: null,
              },
              setWhere: eq(eventDeliveries.tenantId, tenantId),
            }),
        ),
      prune: (before: number) =>
        attempt(() =>
          db
            .delete(domainEvents)
            .where(
              and(
                eq(domainEvents.tenantId, tenantId),
                lt(domainEvents.publishedAt, before),
              ),
            ),
        ),
    };
  }),
}) {
  static readonly Live = Layer.effect(this, this.make);
}
