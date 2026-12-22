import { EdgeApi } from "@tx-agent-kit/application/api";
import { Layer, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import { CampaignsTag } from "@/lib/query-tags";

export class CampaignsQuery extends UiHttpApi.QueryService<CampaignsQuery>()(
  "campaigns/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "campaigns",
    endpoint: "listCampaigns",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId }, query: {} }),
    staleTime: "30 seconds",
    tags: [CampaignsTag],
  },
) {}

export class CreateCampaignCommand extends UiHttpApi.CommandService<CreateCampaignCommand>()(
  "campaigns/Create",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "campaigns",
    endpoint: "createCampaign",
    invalidates: () => [CampaignsTag],
  },
) {}

export class EnrollCampaignCommand extends UiHttpApi.CommandService<EnrollCampaignCommand>()(
  "campaigns/Enroll",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "campaigns",
    endpoint: "enrollCampaign",
    invalidates: () => [CampaignsTag],
  },
) {}

export class CancelCampaignCommand extends UiHttpApi.CommandService<CancelCampaignCommand>()(
  "campaigns/Cancel",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "campaigns",
    endpoint: "cancelCampaign",
    invalidates: () => [CampaignsTag],
  },
) {}

export const CampaignsLayer = Layer.mergeAll(
  CampaignsQuery.layer,
  CreateCampaignCommand.layer,
  EnrollCampaignCommand.layer,
  CancelCampaignCommand.layer,
);
