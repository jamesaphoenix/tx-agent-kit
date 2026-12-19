import { Schema } from "effect";
import { defineListQuery, Filter } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";
import {
  EventDeliveryListQuery,
  EventDeliveryPageSchema,
  EventDeliveryPublicSchema,
} from "@tx-agent-kit/outbox/api";

export {
  EventDeliveryListQuery,
  EventDeliveryPageSchema,
  EventDeliveryPublicSchema,
};

export const NativeJobTargetSchema = Schema.Literals([
  "rendering",
  "agent-runtime",
]);

export const NativeJobStatusSchema = Schema.Literals([
  "requested",
  "ready",
  "awaiting_approval",
  "succeeded",
  "failed",
  "cancelled",
]);

export const NativeJobBillingModeSchema = Schema.Literals(["fixed", "metered"]);

export const NativeJobSchema = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  target: NativeJobTargetSchema,
  kind: Schema.String,
  input: Schema.JsonObject,
  status: NativeJobStatusSchema,
  credits: Schema.Int,
  billingMode: NativeJobBillingModeSchema,
  pricingPolicyId: Schema.NullOr(Schema.String),
  checkpoint: Schema.NullOr(Schema.JsonObject),
  deadlineAt: Schema.Int,
  result: Schema.NullOr(Schema.JsonObject),
  createdAt: Schema.Int,
  completedAt: Schema.NullOr(Schema.Int),
});
export type NativeJobRecord = typeof NativeJobSchema.Type;
export type NativeJobRow = NativeJobRecord;

/** Transitional alias for Wave 1 compatibility. */
export const NativeJob = NativeJobSchema;

export const RequestNativeJob = Schema.Struct({
  id: Schema.String,
  target: NativeJobTargetSchema,
  kind: Schema.String,
  input: Schema.JsonObject,
  deadlineAt: Schema.Int,
  credits: Schema.optional(Schema.Int),
  billing: Schema.optional(
    Schema.Struct({
      mode: Schema.Literal("metered"),
      budgetCredits: Schema.Int,
      pricingPolicyId: Schema.String,
    }),
  ),
});

export const NativeJobListQuery = defineListQuery({
  name: "native-jobs.jobs",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "deadlineAt", "status", "credits", "id"],
  filters: {
    status: Filter.enum([
      "requested",
      "ready",
      "awaiting_approval",
      "succeeded",
      "failed",
      "cancelled",
    ]),
    target: Filter.enum(["rendering", "agent-runtime"]),
    billingMode: Filter.enum(["fixed", "metered"]),
    kind: Filter.text(),
  },
});

export const NativeJobPageSchema =
  NativeJobListQuery.PageSchema(NativeJobSchema);

export const NativeJobErrors = AppHttpErrors;
