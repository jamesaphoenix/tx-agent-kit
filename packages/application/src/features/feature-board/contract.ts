import {
  CreateFeature,
  FeatureListQuery,
  FeatureSchema,
  UpdateFeatureStatus,
} from "@domains/feature-board/api";
import {
  ApiOkSchema,
  bodyContract,
  contract,
  listContract,
  READ,
  resourceParams,
  signedInGroup,
  tenantParams,
  WRITE,
} from "../../platform/contract";

export const listFeatures = listContract({
  id: "listFeatures",
  group: "features",
  command: "features list",
  path: "/api/organizations/:tenantId/features",
  access: "member",
  effects: READ,
  params: tenantParams,
  query: FeatureListQuery,
  item: FeatureSchema,
});

export const createFeature = bodyContract("POST", {
  id: "createFeature",
  group: "features",
  command: "features create",
  path: "/api/organizations/:tenantId/features",
  access: "member",
  effects: WRITE,
  params: tenantParams,
  body: CreateFeature,
  output: FeatureSchema,
});

export const voteFeature = contract("POST", {
  id: "voteFeature",
  group: "features",
  command: "features vote",
  path: "/api/organizations/:tenantId/features/:id/vote",
  access: "member",
  effects: WRITE,
  params: resourceParams,
  output: ApiOkSchema,
});

export const setFeatureStatus = bodyContract("PATCH", {
  id: "setFeatureStatus",
  group: "features",
  command: "features status",
  path: "/api/organizations/:tenantId/features/:id",
  access: "admin",
  effects: WRITE,
  params: resourceParams,
  body: UpdateFeatureStatus,
  output: FeatureSchema,
});

export const featuresContracts = [
  listFeatures,
  createFeature,
  voteFeature,
  setFeatureStatus,
] as const;
export const featuresGroup = signedInGroup("features", featuresContracts);
