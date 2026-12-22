import { EdgeApi } from "@tx-agent-kit/application/api";
import { Layer, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import { FeaturesTag } from "@/lib/query-tags";

export class FeaturesQuery extends UiHttpApi.QueryService<FeaturesQuery>()(
  "features/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "features",
    endpoint: "listFeatures",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId }, query: {} }),
    staleTime: "30 seconds",
    tags: [FeaturesTag],
  },
) {}

export class CreateFeatureCommand extends UiHttpApi.CommandService<CreateFeatureCommand>()(
  "features/Create",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "features",
    endpoint: "createFeature",
    invalidates: () => [FeaturesTag],
  },
) {}

export class VoteFeatureCommand extends UiHttpApi.CommandService<VoteFeatureCommand>()(
  "features/Vote",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "features",
    endpoint: "voteFeature",
    invalidates: () => [FeaturesTag],
  },
) {}

export class SetFeatureStatusCommand extends UiHttpApi.CommandService<SetFeatureStatusCommand>()(
  "features/SetStatus",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "features",
    endpoint: "setFeatureStatus",
    invalidates: () => [FeaturesTag],
  },
) {}

export const FeatureBoardLayer = Layer.mergeAll(
  FeaturesQuery.layer,
  CreateFeatureCommand.layer,
  VoteFeatureCommand.layer,
  SetFeatureStatusCommand.layer,
);
