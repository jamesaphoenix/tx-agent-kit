import {
  boolean,
  index,
  integer,
  tenantTable,
  text,
} from "@tx-agent-kit/runtime/schema";

export const automations = tenantTable(
  "automations",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    name: text("name").notNull(),
    action: text("action", { enum: ["notification"] }).notNull(),
    intervalMs: integer("interval_ms").notNull(),
    nextRunAt: integer("next_run_at").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("automation_tenant_time_idx").on(t.tenantId, t.createdAt),
    index("automation_due_idx").on(t.enabled, t.nextRunAt),
  ],
);

export const automationRuns = tenantTable(
  "automation_runs",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    automationId: text("automation_id").notNull(),
    status: text("status").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("automation_run_time_idx").on(t.tenantId, t.automationId, t.createdAt),
  ],
);

export const tenantTables = { automations, automationRuns };
