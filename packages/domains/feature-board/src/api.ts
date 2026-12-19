import { Schema } from "effect";
import { defineListQuery, Filter } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";

export const FeatureStatusSchema = Schema.Literals([
  "planned",
  "in_progress",
  "done",
  "open",
]);

export const FeatureSchema = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  userId: Schema.String,
  title: Schema.String,
  description: Schema.String,
  status: FeatureStatusSchema,
  createdAt: Schema.Int,
});
export type FeatureRecord = typeof FeatureSchema.Type;

export const FeatureVoteSchema = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  featureId: Schema.String,
  userId: Schema.String,
  createdAt: Schema.Int,
});
export type FeatureVoteRecord = typeof FeatureVoteSchema.Type;

/** Transitional alias for Wave 1 compatibility. */
export const Feature = FeatureSchema;

export const CreateFeature = Schema.Struct({
  title: Schema.String.pipe(
    Schema.check(Schema.isTrimmed()),
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(200)),
  ),
  description: Schema.String.pipe(Schema.check(Schema.isMaxLength(10000))),
});

export const UpdateFeatureStatus = Schema.Struct({
  status: FeatureStatusSchema,
});

export const FeatureListQuery = defineListQuery({
  name: "feature-board.features",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "title", "status", "id"],
  filters: {
    status: Filter.enum(["planned", "in_progress", "done", "open"]),
    title: Filter.text(),
    userId: Filter.text(),
  },
});

export const FeaturePageSchema = FeatureListQuery.PageSchema(FeatureSchema);

export const FeatureBoardErrors = AppHttpErrors;
