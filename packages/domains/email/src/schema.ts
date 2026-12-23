import {
  boolean,
  index,
  integer,
  json,
  tenantTable,
  text,
  uniqueIndex,
} from "@tx-agent-kit/runtime/schema";

export const emailSends = tenantTable(
  "email_sends",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    recipient: text("recipient").notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    status: text("status", {
      enum: ["pending", "sent", "suppressed", "failed", "expired"],
    })
      .notNull()
      .default("pending"),
    /** Goes out even if its recipient has unsubscribed. */
    transactional: boolean("transactional").notNull().default(false),
    providerId: text("provider_id"),
    createdAt: integer("created_at").notNull(),
    sentAt: integer("sent_at"),
  },
  (t) => [
    index("email_tenant_time_idx").on(t.tenantId, t.createdAt),
    index("email_status_time_idx").on(t.status, t.createdAt),
  ],
);

export const emailPreferences = tenantTable(
  "email_preferences",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    recipient: text("recipient").notNull(),
    unsubscribedAt: integer("unsubscribed_at"),
    token: text("token").notNull().unique(),
  },
  (t) => [
    uniqueIndex("preference_tenant_email_idx").on(t.tenantId, t.recipient),
  ],
);

export const campaigns = tenantTable(
  "email_campaigns",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    name: text("name").notNull(),
    trigger: text("trigger").notNull(),
    steps: json("steps")
      .$type<{ delayMs: number; subject: string; body: string }[]>()
      .notNull(),
    createdAt: integer("created_at").notNull(),
    cancelledAt: integer("cancelled_at"),
  },
  (t) => [index("campaign_tenant_trigger_idx").on(t.tenantId, t.trigger)],
);

export const tenantTables = { emailSends, emailPreferences, campaigns };
