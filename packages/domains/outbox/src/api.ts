import { Schema } from "effect";
import { defineListQuery, Filter } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";

export const TraceContextSchema = Schema.Struct({
  traceparent: Schema.String,
  tracestate: Schema.optionalKey(Schema.String),
});

export const DomainEventSchema = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  type: Schema.String,
  payload: Schema.JsonObject,
  traceContext: Schema.NullOr(TraceContextSchema),
  createdAt: Schema.Int,
  publishedAt: Schema.NullOr(Schema.Int),
});
export type DomainEventRecord = typeof DomainEventSchema.Type;

/** Transitional alias for Wave 1 compatibility. */
export const DomainEvent = DomainEventSchema;

export const OutboxMessageSchema = Schema.Struct({
  eventId: Schema.String,
  tenantId: Schema.String,
  databaseId: Schema.String,
});
export type OutboxMessage = typeof OutboxMessageSchema.Type;

/** Public event delivery schema omitting internal lease claimToken. */
export const EventDeliveryPublicSchema = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  eventId: Schema.String,
  consumer: Schema.String,
  status: Schema.Literals(["pending", "accepted", "dead"]),
  attempts: Schema.Int,
  leaseUntil: Schema.NullOr(Schema.Int),
  nextAttemptAt: Schema.Int,
  acceptedAt: Schema.NullOr(Schema.Int),
});
export type EventDeliveryPublic = typeof EventDeliveryPublicSchema.Type;

/** Public alias that never exposes claimToken over HTTP. */
export const EventDelivery = EventDeliveryPublicSchema;

export const EventDeliveryListQuery = defineListQuery({
  name: "outbox.deliveries",
  defaultSort: { field: "nextAttemptAt", order: "asc" },
  sortable: ["nextAttemptAt", "attempts", "status", "id"],
  filters: {
    status: Filter.enum(["pending", "accepted", "dead"]),
    consumer: Filter.text(),
    eventId: Filter.text(),
  },
});

export const EventDeliveryPageSchema = EventDeliveryListQuery.PageSchema(
  EventDeliveryPublicSchema,
);

export const OutboxErrors = AppHttpErrors;
