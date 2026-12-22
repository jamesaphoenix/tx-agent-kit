import {
  CreateFeature,
  Feature,
  FeatureListQuery,
  UpdateFeatureStatus,
} from "@tx-agent-kit/feature-board";
import { Effect, Schema } from "effect";
import { op } from "../operation";
import {
  feature,
  Ok,
  Resource,
  signedIn,
  Tenant,
  TenantList,
  toListQueryInput,
} from "./shared";
export const featuresOperations = {
  listFeatures: op(
    "listFeatures",
    "features list",
    "GET",
    "/api/organizations/:tenantId/features",
    TenantList,
    Schema.Array(Feature),
    (c, i) =>
      feature(c, i, (s) =>
        toListQueryInput(i, FeatureListQuery).pipe(
          Effect.flatMap((query) => s.listPage(query)),
          Effect.map((page) => [...page.items]),
        ),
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
  createFeature: op(
    "createFeature",
    "features create",
    "POST",
    "/api/organizations/:tenantId/features",
    Tenant.pipe(Schema.fieldsAssign(CreateFeature.fields)),
    Feature,
    signedIn((c, i) =>
      feature(c, i, (s) =>
        s.create(c.actor.userId, {
          title: i.title,
          description: i.description,
        }),
      ).pipe(Effect.map((result) => result.feature)),
    ),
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
  voteFeature: op(
    "voteFeature",
    "features vote",
    "POST",
    "/api/organizations/:tenantId/features/:id/vote",
    Resource,
    Ok,
    signedIn((c, i) => feature(c, i, (s) => s.vote(c.actor.userId, i.id))),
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
  setFeatureStatus: op(
    "setFeatureStatus",
    "features status",
    "PATCH",
    "/api/organizations/:tenantId/features/:id",
    Resource.pipe(Schema.fieldsAssign(UpdateFeatureStatus.fields)),
    Feature,
    signedIn((c, i) =>
      feature(c, i, (s) => s.setStatus(c.actor.userId, i.id, i.status)).pipe(
        Effect.map((result) => result.feature),
      ),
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
};
