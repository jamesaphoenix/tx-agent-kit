import { AppApi } from "@tx-agent-kit/application/api";
import { Layer, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { AppClient } from "@/lib/app-client";
import { CreditsTag } from "@/lib/query-tags";

export class CreditsQuery extends UiHttpApi.QueryService<CreditsQuery>()(
  "credits/Account",
  {
    api: AppApi,
    client: AppClient,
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
    api: AppApi,
    client: AppClient,
    group: "credits",
    endpoint: "getCreditLedger",
    staleTime: "30 seconds",
    tags: [CreditsTag],
  },
) {}

export class SetSpendCapCommand extends UiHttpApi.CommandService<SetSpendCapCommand>()(
  "credits/SetSpendCap",
  {
    api: AppApi,
    client: AppClient,
    group: "credits",
    endpoint: "setSpendCap",
    invalidates: () => [CreditsTag],
  },
) {}

export const CreditsLayer = Layer.mergeAll(
  CreditsQuery.layer,
  CreditsLedgerQuery.layer,
  SetSpendCapCommand.layer,
);
