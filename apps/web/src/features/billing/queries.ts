import { EdgeApi } from "@tx-agent-kit/application/api";
import { Layer, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import { BillingTag, CreditsTag } from "@/lib/query-tags";
import { ConfirmCardPaymentCommand } from "./stripe-mount";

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

export class BillingQuery extends UiHttpApi.QueryService<BillingQuery>()(
  "billing/Subscription",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "billing",
    endpoint: "getSubscription",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "1 minute",
    tags: [BillingTag],
  },
) {}

export class BillingCapabilitiesQuery extends UiHttpApi.QueryService<BillingCapabilitiesQuery>()(
  "billing/Capabilities",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "billing",
    endpoint: "getBillingCapabilities",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "1 minute",
    tags: [BillingTag],
  },
) {}

export class BillingRechargeQuery extends UiHttpApi.QueryService<BillingRechargeQuery>()(
  "billing/Recharge",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "billing",
    endpoint: "getRecharge",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "30 seconds",
    tags: [BillingTag],
  },
) {}

export class BillingHistoryQuery extends UiHttpApi.QueryService<BillingHistoryQuery>()(
  "billing/History",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "billing",
    endpoint: "billingHistory",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "1 minute",
    tags: [BillingTag],
  },
) {}

export class StripePublicKeyQuery extends UiHttpApi.QueryService<StripePublicKeyQuery>()(
  "billing/StripePublicKey",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "billing",
    endpoint: "getStripePublicKey",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "5 minutes",
    tags: [BillingTag],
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

export class BillingCheckoutCommand extends UiHttpApi.CommandService<BillingCheckoutCommand>()(
  "billing/Checkout",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "billing",
    endpoint: "checkout",
  },
) {}

export class BillingPortalCommand extends UiHttpApi.CommandService<BillingPortalCommand>()(
  "billing/Portal",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "billing",
    endpoint: "portal",
  },
) {}

export class BillingTopupCommand extends UiHttpApi.CommandService<BillingTopupCommand>()(
  "billing/Topup",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "billing",
    endpoint: "topup",
  },
) {}

export class UpdateRechargeCommand extends UiHttpApi.CommandService<UpdateRechargeCommand>()(
  "billing/UpdateRecharge",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "billing",
    endpoint: "updateRecharge",
    invalidates: () => [BillingTag],
  },
) {}

export const BillingAndCreditsLayer = Layer.mergeAll(
  CreditsQuery.layer,
  CreditsLedgerQuery.layer,
  CreditsUsageQuery.layer,
  BillingQuery.layer,
  BillingCapabilitiesQuery.layer,
  BillingRechargeQuery.layer,
  BillingHistoryQuery.layer,
  StripePublicKeyQuery.layer,
  SetSpendCapCommand.layer,
  BillingCheckoutCommand.layer,
  BillingPortalCommand.layer,
  BillingTopupCommand.layer,
  UpdateRechargeCommand.layer,
  ConfirmCardPaymentCommand.layer,
);
