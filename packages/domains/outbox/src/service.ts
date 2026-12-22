import type { DatabaseClient, JsonObject } from "@tx-agent-kit/runtime";
import {
  currentTrace,
  Database,
  attempt,
  authDatabaseProvider,
  failure,
  required,
} from "@tx-agent-kit/runtime";
import type { ListQueryInput } from "@tx-agent-kit/query";
import {
  recordColumns,
  runListQuery,
  runListQueryFrom,
} from "@tx-agent-kit/query/drizzle";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import {
  DomainEventListQuery,
  EventDeliveryListQuery,
  EventDeliveryPublicSchema,
} from "./api";
import { domainEvents, eventDeliveries } from "./schema";

export const insertEventQuery = (
  db: DatabaseClient,
  event: typeof domainEvents.$inferInsert,
  options?: { readonly onConflictDoNothing?: boolean },
) =>
  options?.onConflictDoNothing
    ? db.insert(domainEvents).values(event).onConflictDoNothing()
    : db.insert(domainEvents).values(event);

const publicDeliveryColumns = recordColumns(
  eventDeliveries,
  EventDeliveryPublicSchema,
);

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

export class Outbox extends Context.Service<Outbox>()("@domains/outbox/service/Outbox", {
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
      eventsPage: (input: ListQueryInput<typeof DomainEventListQuery> = {}) =>
        runListQuery(db, domainEvents, DomainEventListQuery, input, {
          scopeKey: `tenant:${tenantId}`,
          where: [eq(domainEvents.tenantId, tenantId)],
          dialect: authDatabaseProvider,
        }).pipe(
          Effect.mapError((err) =>
            err._tag === "QueryError"
              ? failure("invalid", err.message)
              : failure("unavailable", err.message),
          ),
        ),
      recordEvent: (row: typeof domainEvents.$inferInsert) =>
        attempt(() =>
          db
            .insert(domainEvents)
            .values({ ...row, tenantId })
            .onConflictDoNothing(),
        ).pipe(Effect.asVoid),
      deliveriesPage: (
        input: ListQueryInput<typeof EventDeliveryListQuery> = {},
      ) =>
        runListQueryFrom(db, eventDeliveries, EventDeliveryListQuery, input, {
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
    };
  }),
}) {
  static readonly Live = Layer.effect(this, this.make);
}
