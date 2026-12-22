import {
  BillingCapabilities,
  BillingInvoiceSchema,
  BillingPreferenceAdminSchema,
  SubscriptionPublicSchema,
  UpdateRechargeInput,
} from "@domains/billing/api";
import {
  CommitCredits,
  CreditAccountSchema,
  LedgerEntrySchema,
  ReservationSchema,
  ReserveCredits,
  UsageRecordSchema,
} from "@domains/credits/api";
import { Schema } from "effect";
import {
  ApiOkSchema,
  BILLABLE,
  BILLABLE_IDEMPOTENT,
  bodyContract,
  contract,
  listContract,
  READ,
  resourceParams,
  signedInGroup,
  tenantParams,
  WRITE,
  WRITE_IDEMPOTENT,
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

export const getCreditAccount = contract("GET", {
  id: "getCreditAccount",
  group: "credits",
  command: "credits balance",
  path: "/api/organizations/:tenantId/credits",
  access: "member",
  effects: READ,
  params: tenantParams,
  output: CreditAccountSchema,
});

export const getCreditLedger = listContract({
  id: "getCreditLedger",
  group: "credits",
  command: "credits ledger",
  path: "/api/organizations/:tenantId/credits/ledger",
  access: "member",
  effects: READ,
  params: tenantParams,
  output: Schema.Array(LedgerEntrySchema),
});

export const getUsage = listContract({
  id: "getUsage",
  group: "credits",
  command: "credits usage",
  path: "/api/organizations/:tenantId/usage",
  access: "member",
  effects: READ,
  params: tenantParams,
  output: Schema.Array(UsageRecordSchema),
});

export const reserveCredits = bodyContract("POST", {
  id: "reserveCredits",
  group: "credits",
  command: "credits reserve",
  path: "/api/organizations/:tenantId/credits/reservations",
  access: "admin",
  effects: WRITE_IDEMPOTENT,
  params: tenantParams,
  body: ReserveCredits,
  output: ReservationSchema,
});

export const commitCredits = bodyContract("POST", {
  id: "commitCredits",
  group: "credits",
  command: "credits commit",
  path: "/api/organizations/:tenantId/credits/reservations/:id/commit",
  access: "admin",
  effects: BILLABLE_IDEMPOTENT,
  params: resourceParams,
  body: CommitCredits,
  output: CreditAccountSchema,
});

export const releaseCredits = contract("POST", {
  id: "releaseCredits",
  group: "credits",
  command: "credits release",
  path: "/api/organizations/:tenantId/credits/reservations/:id/release",
  access: "admin",
  effects: WRITE_IDEMPOTENT,
  params: resourceParams,
  output: CreditAccountSchema,
});

export const setSpendCap = bodyContract("PATCH", {
  id: "setSpendCap",
  group: "credits",
  command: "credits cap",
  path: "/api/organizations/:tenantId/credits/cap",
  access: "admin",
  effects: WRITE,
  params: tenantParams,
  body: Schema.Struct({
    amount: Schema.NullOr(
      Schema.Finite.pipe(
        Schema.check(Schema.isInt()),
        Schema.check(Schema.isGreaterThan(0)),
        Schema.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
      ),
    ),
  }),
  output: CreditAccountSchema,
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

export const creditsContracts = [
  getCreditAccount,
  getCreditLedger,
  getUsage,
  reserveCredits,
  commitCredits,
  releaseCredits,
  setSpendCap,
] as const;

export const billingGroup = signedInGroup("billing", billingContracts);
export const creditsGroup = signedInGroup("credits", creditsContracts);
