import { createSelectSchema } from "drizzle-orm/effect-schema";
import { Schema } from "effect";
import { defineListQuery, Filter, publicRecord } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";
import { automationRuns, automations } from "./schema";

export const AutomationSchema = publicRecord(createSelectSchema(automations), {
  public: [
    "id",
    "tenantId",
    "name",
    "action",
    "intervalMs",
    "nextRunAt",
    "enabled",
    "createdAt",
  ],
  private: [],
});

export const AutomationRunSchema = publicRecord(
  createSelectSchema(automationRuns),
  {
    public: ["id", "tenantId", "automationId", "status", "createdAt"],
    private: [],
  },
);

export const CreateAutomationInput = Schema.Struct({
  name: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(120)),
  ),
  action: AutomationSchema.fields.action,
  intervalMs: Schema.Finite.pipe(
    Schema.check(Schema.isInt()),
    Schema.check(Schema.isGreaterThanOrEqualTo(60000)),
  ),
});

export const AutomationListQuery = defineListQuery({
  name: "automation.automations",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "nextRunAt", "name", "id"],
  filters: {
    enabled: Filter.boolean(),
    action: Filter.enum(automations.action.enumValues),
    name: Filter.text(),
  },
});

export const AutomationRunListQuery = defineListQuery({
  name: "automation.runs",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "id"],
  filters: {
    status: Filter.text(),
  },
});

export const AutomationErrors = AppHttpErrors;
