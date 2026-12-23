import type { Schema } from "effect";
import {
  index,
  integer,
  json,
  primaryKey,
  tenantTable,
  text,
} from "@tx-agent-kit/runtime/schema";
export const nativeJobs = tenantTable(
  "native_jobs",
  {
    id: text("id").notNull(),
    tenantId: text("tenant_id").notNull(),
    target: text("target", { enum: ["rendering", "agent-runtime"] })
      .$type<"rendering" | "agent-runtime">()
      .notNull(),
    kind: text("kind").notNull(),
    input: json("input").$type<Schema.JsonObject>().notNull(),
    status: text("status", {
      enum: ["requested", "ready", "awaiting_approval", "succeeded", "failed", "cancelled"],
    })
      .$type<"requested" | "ready" | "awaiting_approval" | "succeeded" | "failed" | "cancelled">()
      .notNull(),
    credits: integer("credits").notNull(),
    billingMode: text("billing_mode", {enum:["fixed","metered"]}).notNull().default("fixed"),
    pricingPolicyId: text("pricing_policy_id"),
    checkpoint: json("checkpoint").$type<Schema.JsonObject>(),
    deadlineAt: integer("deadline_at").notNull(),
    result: json("result").$type<Schema.JsonObject>(),
    createdAt: integer("created_at").notNull(),
    completedAt: integer("completed_at"),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    index("native_jobs_tenant_idx").on(t.tenantId, t.createdAt),
    index("native_jobs_deadline_idx").on(t.status, t.deadlineAt),
  ],
);
export const tenantTables = { nativeJobs };
