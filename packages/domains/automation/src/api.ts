import { Schema } from "effect";
import { defineListQuery, Filter } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";

export const AutomationActionSchema = Schema.Literals(["notification"]);

export const AutomationSchema = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  name: Schema.String,
  action: AutomationActionSchema,
  intervalMs: Schema.Int,
  nextRunAt: Schema.Int,
  enabled: Schema.Boolean,
  createdAt: Schema.Int,
});
export type AutomationRecord = typeof AutomationSchema.Type;

export const AutomationRunSchema = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  automationId: Schema.String,
  status: Schema.String,
  createdAt: Schema.Int,
});
export type AutomationRunRecord = typeof AutomationRunSchema.Type;

/** Transitional aliases for Wave 1 compatibility; prefer AutomationSchema / AutomationRunSchema. */
export const Automation = AutomationSchema;
export const AutomationRun = AutomationRunSchema;

export const CreateAutomationInput = Schema.Struct({
  name: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(120)),
  ),
  action: AutomationActionSchema,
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
    action: Filter.enum(["notification"]),
    name: Filter.text(),
  },
});

export const AutomationPageSchema =
  AutomationListQuery.PageSchema(AutomationSchema);

export const AutomationRunListQuery = defineListQuery({
  name: "automation.runs",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "id"],
  filters: {
    status: Filter.text(),
  },
});

export const AutomationRunPageSchema =
  AutomationRunListQuery.PageSchema(AutomationRunSchema);

export const AutomationErrors = AppHttpErrors;
