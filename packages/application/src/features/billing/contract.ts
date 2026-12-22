import {
  BillingCapabilities,
  BillingInvoiceSchema,
  BillingPreferenceAdminSchema,
  SubscriptionPublicSchema,
  UpdateRechargeInput,
} from "@domains/billing/api";
import { Schema } from "effect";
import {
  ApiOkSchema,
  BILLABLE,
  bodyContract,
  contract,
  READ,
  signedInGroup,
  tenantParams,
  WRITE,
} from "../../platform/contract";

const StripeRedirect = Schema.Struct({ url: Schema.String });

export const getSubscription = contract("GET", {
  id: "getSubscription",
  group: "billing",
  command: "billing subscription",
  path: "/api/organizations/:tenantId/subscription",
  access: "member",
  effects: READ,
  params: tenantParams,
  output: Schema.Array(SubscriptionPublicSchema),
});

export const getBillingCapabilities = contract("GET", {
  id: "getBillingCapabilities",
  group: "billing",
  command: "billing capabilities",
  path: "/api/organizations/:tenantId/billing/capabilities",
  access: "member",
  effects: READ,
  params: tenantParams,
  output: BillingCapabilities,
});

export const checkout = contract("POST", {
  id: "checkout",
  group: "billing",
  command: "billing checkout",
  path: "/api/organizations/:tenantId/billing/checkout",
  access: "admin",
  effects: BILLABLE,
  params: tenantParams,
  output: StripeRedirect,
});

export const portal = contract("POST", {
  id: "portal",
  group: "billing",
  command: "billing portal",
  path: "/api/organizations/:tenantId/billing/portal",
  access: "admin",
  effects: BILLABLE,
  params: tenantParams,
  output: StripeRedirect,
});

export const topup = contract("POST", {
  id: "topup",
  group: "billing",
  command: "billing topup",
  path: "/api/organizations/:tenantId/billing/topup",
  access: "admin",
  effects: BILLABLE,
  params: tenantParams,
  output: StripeRedirect,
});

export const getRecharge = contract("GET", {
  id: "getRecharge",
  group: "billing",
  command: "billing recharge",
  path: "/api/organizations/:tenantId/billing/recharge",
  access: "admin",
  effects: READ,
  params: tenantParams,
  output: BillingPreferenceAdminSchema,
});

export const updateRecharge = bodyContract("PATCH", {
  id: "updateRecharge",
  group: "billing",
  command: "billing recharge-settings",
  path: "/api/organizations/:tenantId/billing/recharge",
  access: "admin",
  effects: WRITE,
  params: tenantParams,
  body: UpdateRechargeInput,
  output: ApiOkSchema,
});

export const getStripePublicKey = contract("GET", {
  id: "getStripePublicKey",
  group: "billing",
  command: "billing public-key",
  path: "/api/organizations/:tenantId/billing/public-key",
  access: "member",
  effects: READ,
  params: tenantParams,
  output: Schema.Struct({ key: Schema.NullOr(Schema.String) }),
});

export const billingHistory = contract("GET", {
  id: "billingHistory",
  group: "billing",
  command: "billing history",
  path: "/api/organizations/:tenantId/billing/history",
  access: "admin",
  effects: READ,
  params: tenantParams,
  output: Schema.Array(BillingInvoiceSchema),
});

export const billingContracts = [
  getSubscription,
  getBillingCapabilities,
  checkout,
  portal,
  topup,
  getRecharge,
  updateRecharge,
  getStripePublicKey,
  billingHistory,
] as const;

export const billingGroup = signedInGroup("billing", billingContracts);
