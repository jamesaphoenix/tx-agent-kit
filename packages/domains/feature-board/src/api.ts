import { createSelectSchema } from "drizzle-orm/effect-schema";
import { Schema } from "effect";
import { defineListQuery, Filter, publicRecord } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";
import { features } from "./schema";

export const FeatureSchema = publicRecord(createSelectSchema(features), {
  public: [
    "id",
    "tenantId",
    "userId",
    "title",
    "description",
    "status",
    "createdAt",
  ],
  private: [],
});

export const CreateFeature = Schema.Struct({
  title: Schema.String.pipe(
    Schema.check(Schema.isTrimmed()),
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(200)),
  ),
  description: Schema.String.pipe(Schema.check(Schema.isMaxLength(10000))),
});

export const UpdateFeatureStatus = Schema.Struct({
  status: FeatureSchema.fields.status,
});

export const FeatureListQuery = defineListQuery({
  name: "feature-board.features",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "title", "status", "id"],
  filters: {
    status: Filter.enum(features.status.enumValues),
    title: Filter.text(),
    userId: Filter.text(),
  },
});

export const FeatureBoardErrors = AppHttpErrors;
