import { Billing } from "@tx-agent-kit/billing";
import {
  BillingCapabilities,
  BillingInvoiceSchema,
  BillingPreferenceAdminSchema,
  SubscriptionPublicSchema,
  UpdateRechargeInput,
} from "@tx-agent-kit/billing/api";
import { Schema } from "effect";
import { inControl } from "../context";
import { billingLayer } from "../layers";
import { op } from "../operation";
import { Ok, Tenant } from "./shared";

/** The three Stripe pages differ only by mode; each answers with the URL to send the browser to. */
const stripePage = <Mode extends "checkout" | "portal" | "topup">(mode: Mode) =>
  op(
    mode,
    `billing ${mode}`,
    "POST",
    `/api/organizations/:tenantId/billing/${mode}`,
    Tenant,
    Schema.Struct({ url: Schema.String }),
    (c, i) =>
      inControl(
        c.env,
        Billing.use((s) => s.checkout(i.tenantId, mode)),
        billingLayer(c.env),
      ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
      group: "billing",
    },
  );

export const billingOperations = {
  getSubscription: op(
    "getSubscription",
    "billing subscription",
    "GET",
    "/api/organizations/:tenantId/subscription",
    Tenant,
    Schema.Array(SubscriptionPublicSchema),
    (c, i) =>
      inControl(
        c.env,
        Billing.use((s) => s.subscriptionPublic(i.tenantId)),
        billingLayer(c.env),
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      group: "billing",
    },
  ),
  getBillingCapabilities: op(
    "getBillingCapabilities",
    "billing capabilities",
    "GET",
    "/api/organizations/:tenantId/billing/capabilities",
    Tenant,
    BillingCapabilities,
    (c, i) =>
      inControl(
        c.env,
        Billing.use((s) => s.capabilities(i.tenantId)),
        billingLayer(c.env),
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      group: "billing",
    },
  ),
  checkout: stripePage("checkout"),
  portal: stripePage("portal"),
  topup: stripePage("topup"),
  getRecharge: op(
    "getRecharge",
    "billing recharge",
    "GET",
    "/api/organizations/:tenantId/billing/recharge",
    Tenant,
    BillingPreferenceAdminSchema,
    (c, i) =>
      inControl(
        c.env,
        Billing.use((s) => s.recharge(i.tenantId)),
        billingLayer(c.env),
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      admin: true,
      group: "billing",
    },
  ),
  updateRecharge: op(
    "updateRecharge",
    "billing recharge-settings",
    "PATCH",
    "/api/organizations/:tenantId/billing/recharge",
    Tenant.pipe(Schema.fieldsAssign(UpdateRechargeInput.fields)),
    Ok,
    (c, i) =>
      inControl(
        c.env,
        Billing.use((s) => s.updateRecharge(i.tenantId, i)),
        billingLayer(c.env),
      ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
      group: "billing",
    },
  ),
  getStripePublicKey: op(
    "getStripePublicKey",
    "billing public-key",
    "GET",
    "/api/organizations/:tenantId/billing/public-key",
    Tenant,
    Schema.Struct({ key: Schema.NullOr(Schema.String) }),
    (c) =>
      inControl(
        c.env,
        Billing.use((s) => s.publicKey()),
        billingLayer(c.env),
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      group: "billing",
    },
  ),
  billingHistory: op(
    "billingHistory",
    "billing history",
    "GET",
    "/api/organizations/:tenantId/billing/history",
    Tenant,
    Schema.Array(BillingInvoiceSchema),
    (c, i) =>
      inControl(
        c.env,
        Billing.use((s) => s.history(i.tenantId)),
        billingLayer(c.env),
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      admin: true,
      group: "billing",
    },
  ),
};
