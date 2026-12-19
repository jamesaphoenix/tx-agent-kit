import {
  CreateFeature,
  Feature,
  FeatureListQuery,
  UpdateFeatureStatus,
} from "@tx-agent-kit/feature-board";
import { Effect, Schema } from "effect";
import { op } from "../operation";
import {
  actor,
  feature,
  Ok,
  Resource,
  Tenant,
  TenantList,
  toListQueryInput,
} from "./shared";
export const featuresOperations = [
  op(
    "listFeatures",
    "features list",
    "GET",
    "/api/organizations/:tenantId/features",
    TenantList,
    Schema.Array(Feature),
    (c, i) =>
      feature(c, i, (s) =>
        s
          .listPage(toListQueryInput(i, FeatureListQuery))
          .pipe(Effect.map((page) => [...page.items])),
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      group: "features",
    },
  ),
  op(
    "createFeature",
    "features create",
    "POST",
    "/api/organizations/:tenantId/features",
    Tenant.pipe(Schema.fieldsAssign(CreateFeature.fields)),
    Feature,
    (c, i) =>
      feature(c, i, (s) =>
        s.create(actor(c).userId, {
          title: i.title,
          description: i.description,
        }),
      ).pipe(Effect.map((result) => result.feature)),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      group: "features",
    },
  ),
  op(
    "voteFeature",
    "features vote",
    "POST",
    "/api/organizations/:tenantId/features/:id/vote",
    Resource,
    Ok,
    (c, i) => feature(c, i, (s) => s.vote(actor(c).userId, i.id)),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      group: "features",
    },
  ),
  op(
    "setFeatureStatus",
    "features status",
    "PATCH",
    "/api/organizations/:tenantId/features/:id",
    Resource.pipe(Schema.fieldsAssign(UpdateFeatureStatus.fields)),
    Feature,
    (c, i) =>
      feature(c, i, (s) => s.setStatus(actor(c).userId, i.id, i.status)).pipe(
        Effect.map((result) => result.feature),
      ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
      group: "features",
    },
  ),
];
