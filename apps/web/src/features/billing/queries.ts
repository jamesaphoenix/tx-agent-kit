import { EdgeApi } from "@tx-agent-kit/application/api";
import { Layer, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import { BillingTag } from "@/lib/query-tags";
import { ConfirmCardPaymentCommand } from "./stripe-mount";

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

export const BillingLayer = Layer.mergeAll(
  BillingQuery.layer,
  BillingCapabilitiesQuery.layer,
  BillingRechargeQuery.layer,
  BillingHistoryQuery.layer,
  StripePublicKeyQuery.layer,
  BillingCheckoutCommand.layer,
  BillingPortalCommand.layer,
  BillingTopupCommand.layer,
  UpdateRechargeCommand.layer,
  ConfirmCardPaymentCommand.layer,
);
