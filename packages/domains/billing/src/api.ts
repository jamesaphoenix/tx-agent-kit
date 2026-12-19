import { Schema } from "effect";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";

export const BillingCapabilities = Schema.Struct({
  checkoutAvailable: Schema.Boolean,
  portalAvailable: Schema.Boolean,
  topupAvailable: Schema.Boolean,
  message: Schema.NullOr(Schema.String),
});
export type BillingCapabilitiesValue = typeof BillingCapabilities.Type;

/** Member-facing subscription schema omitting internal Stripe identifiers. */
export const SubscriptionPublicSchema = Schema.Struct({
  tenantId: Schema.String,
  status: Schema.String,
  priceId: Schema.NullOr(Schema.String),
  updatedAt: Schema.Int,
});
export type SubscriptionPublic = typeof SubscriptionPublicSchema.Type;

/** Member-facing billing preference schema omitting payment secret and pending intent fields. */
export const BillingPreferencePublicSchema = Schema.Struct({
  tenantId: Schema.String,
  enabled: Schema.Boolean,
  threshold: Schema.Int,
  monthlyLimitCents: Schema.Int,
  lastAttemptAt: Schema.Int,
  status: Schema.String,
});
export type BillingPreferencePublic = typeof BillingPreferencePublicSchema.Type;

/** Admin-only billing preference schema (includes 3DS confirmation secret). */
export const BillingPreferenceAdminSchema = Schema.Struct({
  tenantId: Schema.String,
  enabled: Schema.Boolean,
  threshold: Schema.Int,
  monthlyLimitCents: Schema.Int,
  lastAttemptAt: Schema.Int,
  pendingPaymentIntentId: Schema.NullOr(Schema.String),
  status: Schema.String,
  clientSecret: Schema.NullOr(Schema.String),
});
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
