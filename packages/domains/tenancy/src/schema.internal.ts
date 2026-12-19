// Server-only internal tenancy placement directory table.
// Never import this module from browser-safe /api contracts.
import { integer, table, text } from "@tx-agent-kit/runtime/schema";

export const tenantLocations = table("tenant_locations", {
  tenantId: text("tenant_id").primaryKey(),
  databaseId: text("database_id").notNull(),
  state: text("state", { enum: ["active", "moving", "disabled"] })
    .notNull()
    .default("active"),
  createdAt: integer("created_at").notNull(),
});

export const internalControlTables = { tenantLocations };
