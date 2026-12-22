import { createSelectSchema } from "drizzle-orm/effect-schema";
import { Schema } from "effect";
import { publicRecord } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";
import { billingPreferences, subscriptions } from "./schema";

export const BillingCapabilities = Schema.Struct({
  checkoutAvailable: Schema.Boolean,
  portalAvailable: Schema.Boolean,
  topupAvailable: Schema.Boolean,
  message: Schema.NullOr(Schema.String),
});
export type BillingCapabilitiesValue = typeof BillingCapabilities.Type;

/** The subscription a member may see. */
export const SubscriptionPublicSchema = publicRecord(
  createSelectSchema(subscriptions),
  {
    public: ["tenantId", "status", "priceId", "updatedAt"],
    private: ["stripeCustomerId", "stripeSubscriptionId"],
  },
);

/** The recharge settings a member may see. */
export const BillingPreferencePublicSchema = publicRecord(
  createSelectSchema(billingPreferences),
  {
    public: [
      "tenantId",
      "enabled",
      "threshold",
      "monthlyLimitCents",
      "lastAttemptAt",
      "status",
    ],
    private: ["pendingPaymentIntentId", "clientSecret"],
  },
);

/** For administrators only: `clientSecret` lets the browser confirm a 3DS payment. */
export const BillingPreferenceAdminSchema = publicRecord(
  createSelectSchema(billingPreferences),
  {
    public: [
      "tenantId",
      "enabled",
      "threshold",
      "monthlyLimitCents",
      "lastAttemptAt",
      "pendingPaymentIntentId",
      "status",
      "clientSecret",
    ],
    private: [],
  },
);
export type BillingPreferenceAdmin = typeof BillingPreferenceAdminSchema.Type;

export const UpdateRechargeInput = Schema.Struct({
  enabled: Schema.Boolean,
  threshold: Schema.Finite.pipe(
    Schema.check(Schema.isInt()),
    Schema.check(Schema.isGreaterThan(0)),
    Schema.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
  ),
  monthlyLimitCents: Schema.Finite.pipe(
    Schema.check(Schema.isInt()),
    Schema.check(Schema.isGreaterThan(0)),
    Schema.check(Schema.isLessThanOrEqualTo(100000000)),
  ),
});
export type UpdateRechargeInputValue = typeof UpdateRechargeInput.Type;

export const BillingInvoiceSchema = Schema.Struct({
  id: Schema.String,
  status: Schema.NullOr(Schema.String),
  amount: Schema.Finite,
  currency: Schema.String,
  url: Schema.NullOr(Schema.String),
  createdAt: Schema.Finite,
});
export type BillingInvoice = typeof BillingInvoiceSchema.Type;

export const billingCapabilities = (
  config: {
    secret?: string;
    priceId?: string;
    topupPriceId?: string;
    topupCredits?: string;
  },
  customerId?: string,
): BillingCapabilitiesValue => ({
  checkoutAvailable: Boolean(config.secret && config.priceId),
  topupAvailable: Boolean(
    config.secret &&
      config.topupPriceId &&
      Number.isSafeInteger(Number(config.topupCredits)) &&
      Number(config.topupCredits) > 0,
  ),
  portalAvailable: Boolean(config.secret && customerId),
  message: !config.secret
    ? "Billing is not configured for this environment. You can continue using your workspace."
    : !config.priceId
      ? "Plan checkout is not configured. Contact support to choose a plan."
      : null,
});

export const BillingErrors = AppHttpErrors;
