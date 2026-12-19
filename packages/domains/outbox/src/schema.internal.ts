// Server-only internal outbox tables (domain events, event deliveries).
// Never import this module from browser-safe /api contracts.
import type { Schema } from "effect";
import { index, integer, table, text } from "@tx-agent-kit/runtime/schema";

export const domainEvents = table(
  "domain_events",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    type: text("type").notNull(),
    payload: text("payload", { mode: "json" })
      .$type<Schema.JsonObject>()
      .notNull(),
    traceContext: text("trace_context", { mode: "json" }).$type<{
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

export const eventDeliveries = table(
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
    index("event_deliveries_pending_idx").on(
      t.consumer,
      t.status,
      t.nextAttemptAt,
      t.leaseUntil,
    ),
  ],
);

export const internalTenantTables = { domainEvents, eventDeliveries };
