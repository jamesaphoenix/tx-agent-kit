import { CampaignListQuery, CampaignSchema } from "@domains/email/api";
import { Schema } from "effect";
import {
  ApiEmail,
  ApiName,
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

export const listCampaigns = listContract({
  id: "listCampaigns",
  group: "campaigns",
  command: "campaigns list",
  path: "/api/organizations/:tenantId/campaigns",
  access: "admin",
  effects: READ,
  module: "campaigns",
  params: tenantParams,
  query: CampaignListQuery,
  item: CampaignSchema,
});

export const createCampaign = bodyContract("POST", {
  id: "createCampaign",
  group: "campaigns",
  command: "campaigns create",
  path: "/api/organizations/:tenantId/campaigns",
  access: "admin",
  effects: WRITE,
  module: "campaigns",
  params: tenantParams,
  body: Schema.Struct({
    name: ApiName,
    trigger: ApiName,
    steps: Schema.Array(
      Schema.Struct({
        delayMs: Schema.Finite.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isGreaterThanOrEqualTo(0)),
        ),
        subject: ApiName,
        body: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
      }),
    ).pipe(Schema.check(Schema.isMinLength(1)), Schema.check(Schema.isMaxLength(20))),
  }),
  output: CampaignSchema,
});

export const enrollCampaign = bodyContract("POST", {
  id: "enrollCampaign",
  group: "campaigns",
  command: "campaigns enroll",
  path: "/api/organizations/:tenantId/campaigns/:id/enroll",
  access: "admin",
  effects: WRITE,
  module: "campaigns",
  params: resourceParams,
  body: Schema.Struct({
    email: ApiEmail,
  }),
  output: ApiOkSchema,
});

export const cancelCampaign = contract("POST", {
  id: "cancelCampaign",
  group: "campaigns",
  command: "campaigns cancel",
  path: "/api/organizations/:tenantId/campaigns/:id/cancel",
  access: "admin",
  effects: WRITE,
  module: "campaigns",
  params: resourceParams,
  output: ApiOkSchema,
});

export const campaignsContracts = [
  listCampaigns,
  createCampaign,
  enrollCampaign,
  cancelCampaign,
] as const;
export const campaignsGroup = signedInGroup("campaigns", campaignsContracts);
