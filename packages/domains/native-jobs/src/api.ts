import { createSelectSchema } from "drizzle-orm/effect-schema";
import { Schema } from "effect";
import { defineListQuery, Filter, publicRecord } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";
import { nativeJobs } from "./schema";

export const NativeJobSchema = publicRecord(
  createSelectSchema(nativeJobs, {
    input: () => Schema.JsonObject,
    checkpoint: () => Schema.JsonObject,
    result: () => Schema.JsonObject,
  }),
  {
    public: [
      "id",
      "tenantId",
      "target",
      "kind",
      "input",
      "status",
      "credits",
      "billingMode",
      "pricingPolicyId",
      "checkpoint",
      "deadlineAt",
      "result",
      "createdAt",
      "completedAt",
    ],
    private: [],
  },
);
export type NativeJobRow = typeof NativeJobSchema.Type;

export const NativeJobTargetSchema = NativeJobSchema.fields.target;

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
    status: Filter.enum(nativeJobs.status.enumValues),
    target: Filter.enum(nativeJobs.target.enumValues),
    billingMode: Filter.enum(nativeJobs.billingMode.enumValues),
    kind: Filter.text(),
  },
});

export const NativeJobErrors = AppHttpErrors;
