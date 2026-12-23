import { AppApi } from "@tx-agent-kit/application/api";
import { Layer } from "effect";
import { UiHttpApi } from "effect/ui";
import { AppClient } from "@/lib/app-client";
import { FeaturesTag } from "@/lib/query-tags";

export class FeaturesQuery extends UiHttpApi.QueryService<FeaturesQuery>()(
  "features/List",
  {
    api: AppApi,
    client: AppClient,
    group: "features",
    endpoint: "listFeatures",
    staleTime: "30 seconds",
    tags: [FeaturesTag],
  },
) {}

export class CreateFeatureCommand extends UiHttpApi.CommandService<CreateFeatureCommand>()(
  "features/Create",
  {
    api: AppApi,
    client: AppClient,
    group: "features",
    endpoint: "createFeature",
    invalidates: () => [FeaturesTag],
  },
) {}

export class VoteFeatureCommand extends UiHttpApi.CommandService<VoteFeatureCommand>()(
  "features/Vote",
  {
    api: AppApi,
    client: AppClient,
    group: "features",
    endpoint: "voteFeature",
    invalidates: () => [FeaturesTag],
  },
) {}

export class SetFeatureStatusCommand extends UiHttpApi.CommandService<SetFeatureStatusCommand>()(
  "features/SetStatus",
  {
    api: AppApi,
    client: AppClient,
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
