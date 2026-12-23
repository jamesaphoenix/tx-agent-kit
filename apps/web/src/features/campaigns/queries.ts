import { AppApi } from "@tx-agent-kit/application/api";
import { Layer } from "effect";
import { UiHttpApi } from "effect/ui";
import { AppClient } from "@/lib/app-client";
import { CampaignsTag } from "@/lib/query-tags";

export class CampaignsQuery extends UiHttpApi.QueryService<CampaignsQuery>()(
  "campaigns/List",
  {
    api: AppApi,
    client: AppClient,
    group: "campaigns",
    endpoint: "listCampaigns",
    staleTime: "30 seconds",
    tags: [CampaignsTag],
  },
) {}

export class CreateCampaignCommand extends UiHttpApi.CommandService<CreateCampaignCommand>()(
  "campaigns/Create",
  {
    api: AppApi,
    client: AppClient,
    group: "campaigns",
    endpoint: "createCampaign",
    invalidates: () => [CampaignsTag],
  },
) {}

export class EnrollCampaignCommand extends UiHttpApi.CommandService<EnrollCampaignCommand>()(
  "campaigns/Enroll",
  {
    api: AppApi,
    client: AppClient,
    group: "campaigns",
    endpoint: "enrollCampaign",
    invalidates: () => [CampaignsTag],
  },
) {}

export class CancelCampaignCommand extends UiHttpApi.CommandService<CancelCampaignCommand>()(
  "campaigns/Cancel",
  {
    api: AppApi,
    client: AppClient,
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
