import { EdgeApi } from "@tx-agent-kit/application/api";
import { Layer, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import { CreditsTag } from "@/lib/query-tags";

export class CreditsQuery extends UiHttpApi.QueryService<CreditsQuery>()(
  "credits/Account",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "credits",
    endpoint: "getCreditAccount",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "30 seconds",
    tags: [CreditsTag],
  },
) {}

export class CreditsLedgerQuery extends UiHttpApi.QueryService<CreditsLedgerQuery>()(
  "credits/Ledger",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "credits",
    endpoint: "getCreditLedger",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId }, query: {} }),
    staleTime: "30 seconds",
    tags: [CreditsTag],
  },
) {}

export class CreditsUsageQuery extends UiHttpApi.QueryService<CreditsUsageQuery>()(
  "credits/Usage",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "credits",
    endpoint: "getUsage",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId }, query: {} }),
    staleTime: "30 seconds",
    tags: [CreditsTag],
  },
) {}

export class SetSpendCapCommand extends UiHttpApi.CommandService<SetSpendCapCommand>()(
  "credits/SetSpendCap",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "credits",
    endpoint: "setSpendCap",
    invalidates: () => [CreditsTag],
  },
) {}

export const CreditsLayer = Layer.mergeAll(
  CreditsQuery.layer,
  CreditsLedgerQuery.layer,
  CreditsUsageQuery.layer,
  SetSpendCapCommand.layer,
);
