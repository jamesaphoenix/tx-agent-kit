import type { Schema } from "effect";
import { index, integer, json, tenantTable, text } from "@tx-agent-kit/runtime/schema";

export const domainEvents = tenantTable(
  "domain_events",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    type: text("type").notNull(),
    payload: json("payload")
      .$type<Schema.JsonObject>()
      .notNull(),
    traceContext: json("trace_context").$type<{
      traceparent: string;
      tracestate?: string;
    }>(),
    createdAt: integer("created_at").notNull(),
    publishedAt: integer("published_at"),
  },
  (t) => [
    index("outbox_pending_idx").on(t.publishedAt, t.createdAt),
    index("outbox_tenant_idx").on(t.tenantId),
  ],
);

export const eventDeliveries = tenantTable(
  "event_deliveries",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    eventId: text("event_id").notNull(),
    consumer: text("consumer").notNull(),
    status: text("status", { enum: ["pending", "accepted", "dead"] })
      .$type<"pending" | "accepted" | "dead">()
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    leaseUntil: integer("lease_until"),
    claimToken: text("claim_token"),
    nextAttemptAt: integer("next_attempt_at").notNull().default(0),
    acceptedAt: integer("accepted_at"),
  },
  (t) => [
    index("event_deliveries_event_idx").on(t.tenantId, t.eventId, t.consumer),
    index("event_deliveries_accepted_idx").on(t.acceptedAt),
    index("event_deliveries_pending_idx").on(
      t.consumer,
      t.status,
      t.nextAttemptAt,
      t.leaseUntil,
    ),
  ],
);

export const tenantTables = { domainEvents, eventDeliveries };
