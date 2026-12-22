import { EdgeApi } from "@tx-agent-kit/application/api";
import { Layer, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import { ApiKeysTag } from "@/lib/query-tags";

export class ApiKeysQuery extends UiHttpApi.QueryService<ApiKeysQuery>()(
  "keys/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "keys",
    endpoint: "listApiKeys",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "30 seconds",
    tags: [ApiKeysTag],
  },
) {}

export class CreateApiKeyCommand extends UiHttpApi.CommandService<CreateApiKeyCommand>()(
  "keys/Create",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "keys",
    endpoint: "createApiKey",
    invalidates: () => [ApiKeysTag],
  },
) {}

export class RevokeApiKeyCommand extends UiHttpApi.CommandService<RevokeApiKeyCommand>()(
  "keys/Revoke",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "keys",
    endpoint: "revokeApiKey",
    invalidates: () => [ApiKeysTag],
  },
) {}

export const ApiKeysLayer = Layer.mergeAll(
  ApiKeysQuery.layer,
  CreateApiKeyCommand.layer,
  RevokeApiKeyCommand.layer,
);
