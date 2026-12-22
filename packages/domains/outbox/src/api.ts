import { createSelectSchema } from "drizzle-orm/effect-schema";
import { Schema } from "effect";
import { defineListQuery, Filter, publicRecord } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";
import { domainEvents, eventDeliveries } from "./schema";

export const TraceContextSchema = Schema.Struct({
  traceparent: Schema.String,
  tracestate: Schema.optionalKey(Schema.String),
});

export const DomainEventSchema = publicRecord(
  createSelectSchema(domainEvents, {
    payload: () => Schema.JsonObject,
    traceContext: () => TraceContextSchema,
  }),
  {
    public: [
      "id",
      "tenantId",
      "type",
      "payload",
      "traceContext",
      "createdAt",
      "publishedAt",
    ],
    private: [],
  },
);

export const DomainEventListQuery = defineListQuery({
  name: "outbox.events",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "type", "id"],
  filters: { type: Filter.text(), publishedAt: Filter.nullable() },
});

export const OutboxMessageSchema = Schema.Struct({
  eventId: Schema.String,
  tenantId: Schema.String,
  databaseId: Schema.String,
});
export type OutboxMessage = typeof OutboxMessageSchema.Type;

export const EventDeliveryPublicSchema = publicRecord(
  createSelectSchema(eventDeliveries),
  {
    public: [
      "id",
      "tenantId",
      "eventId",
      "consumer",
      "status",
      "attempts",
      "leaseUntil",
      "nextAttemptAt",
      "acceptedAt",
    ],
    private: ["claimToken"],
  },
);

export const EventDeliveryListQuery = defineListQuery({
  name: "outbox.deliveries",
  defaultSort: { field: "nextAttemptAt", order: "asc" },
  sortable: ["nextAttemptAt", "attempts", "status", "id"],
  filters: {
    status: Filter.enum(eventDeliveries.status.enumValues),
    consumer: Filter.text(),
    eventId: Filter.text(),
  },
});

export const OutboxErrors = AppHttpErrors;
