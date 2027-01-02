import {
  Billing,
  RECHARGE_COOLDOWN_MS,
  StripePayments,
  isTopup,
  stripePaymentsLayer,
  topupMetadata,
  type BillingPaymentIntent,
} from "@domains/billing";
import { Credits } from "@domains/credits";
import { FeedbackHubService } from "@domains/feedback";
import { Outbox, eventRow } from "@domains/outbox";
import {
  failure,
  provideScoped,
  type DatabaseBinding,
  type AppEnv,
  type JsonObject,
} from "@tx-agent-kit/runtime";
import { Effect, Layer } from "effect";
import Stripe from "stripe";
import {
  inControl,
  inTenant,
  inTenantDatabase,
  resolveTenant,
} from "../platform/context";
import { billingLayer } from "../platform/layers";

const NEW_SUBSCRIPTION_SECONDS = 7 * 24 * 60 * 60;

const reference = (
  value:
    | string
    | {
        id: string;
      }
    | null,
) => (typeof value === "string" ? value : value?.id);

interface OutboxNotice {
  readonly tenantId: string;
  readonly id: string;
  readonly type: string;
  readonly payload?: JsonObject;
}

const notify = (
  env: AppEnv,
  { tenantId, id, type, payload = {} }: OutboxNotice,
) =>
  Effect.gen(function* () {
    const row = yield* eventRow(tenantId, type, payload, id);
    yield* inTenant(
      env,
      tenantId,
      Outbox.use((s) => s.recordEvent(row)),
      Outbox.Live,
    );
  });

const resolveCanceledAt = (
  sub: Stripe.Subscription,
  eventCreated: number,
): number | null => {
  if (sub.canceled_at) return sub.canceled_at * 1000;
  if (sub.status === "canceled") return eventCreated * 1000;
  return null;
};

const hasCancellationSignal = (sub: Stripe.Subscription): boolean => {
  const details = sub.cancellation_details;
  const hasDetails = Boolean(
    details &&
      (details.reason !== null ||
        details.feedback !== null ||
        details.comment !== null),
  );
  return hasDetails || sub.status === "canceled" || sub.cancel_at_period_end;
};

const recordCancellationFeedbackIfNeeded = (
  tenantId: string,
  sub: Stripe.Subscription,
  eventCreated: number,
) =>
  Effect.gen(function* () {
    if (!hasCancellationSignal(sub)) return;
    const details = sub.cancellation_details;
    const feedbackHub = yield* FeedbackHubService;
    yield* feedbackHub.recordCancellationFeedback({
      stripeSubscriptionId: sub.id,
      organizationId: tenantId,
      userId: sub.metadata.userId ?? null,
      reason: details?.reason ?? null,
      feedback: details?.feedback ?? null,
      comment: details?.comment ?? null,
      canceledAt: resolveCanceledAt(sub, eventCreated),
    });
  });

const notifySubscriptionLifecycle = (
  env: AppEnv,
  tenantId: string,
  sub: Stripe.Subscription,
  eventCreated: number,
) =>
  Effect.gen(function* () {
    // Keyed by subscription, so status flaps and renewals never repeat it.
    // The age limit keeps long-standing subscribers from being thanked on their next webhook.
    if (
      (sub.status === "active" || sub.status === "trialing") &&
      eventCreated - sub.created < NEW_SUBSCRIPTION_SECONDS
    ) {
      yield* notify(env, {
        tenantId,
        id: `${sub.id}:started`,
        type: "billing.subscription_started",
      });
    }
    if (sub.status === "canceled") {
      yield* notify(env, {
        tenantId,
        id: `${sub.id}:cancelled`,
        type: "billing.subscription_cancelled",
      });
    }
  });

const handleSubscriptionEvent = (
  env: AppEnv,
  sub: Stripe.Subscription,
  eventCreated: number,
) =>
  Effect.gen(function* () {
    const billing = yield* Billing;
    const tenantId = sub.metadata.tenantId;
    if (!tenantId)
      return yield* failure("invalid", "Subscription organization metadata missing");
    yield* billing.upsertSubscription({
      tenantId,
      stripeCustomerId:
        typeof sub.customer === "string" ? sub.customer : sub.customer.id,
      stripeSubscriptionId: sub.id,
      status: sub.status,
      priceId: sub.items.data[0]?.price.id ?? null,
      updatedAt: eventCreated * 1000,
    });
    // Stripe repeats an event whose first try stopped halfway, so ask what is saved, not what changed.
    const [saved] = yield* billing.subscription(tenantId);
    const isCurrent =
      saved?.stripeSubscriptionId === sub.id && saved.status === sub.status;
    yield* recordCancellationFeedbackIfNeeded(tenantId, sub, eventCreated);
    if (isCurrent) {
      yield* notifySubscriptionLifecycle(env, tenantId, sub, eventCreated);
    }
  });

const handleCheckoutCompleted = (
  env: AppEnv,
  session: Stripe.Checkout.Session,
) =>
  Effect.gen(function* () {
    if (
      session.mode === "payment" &&
      session.payment_status === "paid" &&
      isTopup(session.metadata)
    ) {
      yield* recordTopup(env, {
        id: reference(session.payment_intent),
        amount_received: session.amount_total,
        metadata: {
          ...session.metadata,
          tenantId: session.client_reference_id,
        },
      });
    }
  });

const handleChargeRefunded = (
  env: AppEnv,
  charge: Stripe.Charge,
  eventId: string,
) =>
  Effect.gen(function* () {
    const billing = yield* Billing;
    const purchase = yield* findPurchase(charge.payment_intent);
    if (!purchase) return;
    if (
      !Number.isSafeInteger(charge.amount_refunded) ||
      charge.amount_refunded < 0 ||
      charge.amount_refunded > purchase.amountCents
    )
      return yield* failure("invalid", "Invalid refund amount");
    const target = Number(
      (BigInt(purchase.credits) * BigInt(charge.amount_refunded)) /
        BigInt(purchase.amountCents),
    );
    yield* inTenant(
      env,
      purchase.tenantId,
      Credits.use((service) =>
        service.refund(
          `refund:${charge.id}:${charge.amount_refunded}`,
          purchase.paymentIntentId,
          target,
        ),
      ),
      Credits.Live,
    );
    yield* billing.recordPurchaseRefund(purchase.id, charge.amount_refunded);
    yield* notify(env, {
      tenantId: purchase.tenantId,
      id: eventId,
      type: "billing.credits_refunded",
      payload: { credits: target },
    });
  });

const handleDisputeEvent = (
  env: AppEnv,
  dispute: Stripe.Dispute,
  event: { readonly id: string; readonly type: string },
) =>
  Effect.gen(function* () {
    const billing = yield* Billing;
    const purchase = yield* findPurchase(dispute.payment_intent);
    if (!purchase) return;
    yield* billing.recordDispute({
      id: dispute.id,
      tenantId: purchase.tenantId,
      status: dispute.status,
    });
    yield* settleDebt(env, purchase.tenantId);
    yield* notify(env, {
      tenantId: purchase.tenantId,
      id: event.id,
      type:
        event.type === "charge.dispute.created"
          ? "billing.dispute_created"
          : "billing.dispute_resolved",
    });
  });

const handleInvoicePaymentFailed = (
  env: AppEnv,
  invoice: Stripe.Invoice,
  eventId: string,
) =>
  Effect.gen(function* () {
    const billing = yield* Billing;
    const sub = yield* billing.findSubscriptionByCustomer(
      reference(invoice.customer) ?? "",
    );
    if (sub) {
      yield* notify(env, {
        tenantId: sub.tenantId,
        id: eventId,
        type: "billing.payment_failed",
      });
    }
  });

const handlePaymentIntentFailed = (
  env: AppEnv,
  intent: Stripe.PaymentIntent,
) =>
  Effect.gen(function* () {
    const { id, metadata } = intent;
    if (!isTopup(metadata) || !metadata.tenantId) return;
    const billing = yield* Billing;
    const stripe = yield* StripePayments;
    const recharge = yield* billing.recharge(metadata.tenantId);
    // Events can arrive late, so act on what Stripe says now.
    if (recharge.pendingPaymentIntentId === id) {
      yield* settleRecharge(env, metadata.tenantId, yield* stripe.intent(id));
    }
  });

const dispatchStripeEvent = (env: AppEnv, event: Stripe.Event) => {
  if (
    event.type.startsWith("customer.subscription.") &&
    event.data.object.object === "subscription"
  ) {
    return handleSubscriptionEvent(env, event.data.object, event.created);
  }
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      return handleCheckoutCompleted(env, event.data.object);
    case "charge.refunded":
      return handleChargeRefunded(env, event.data.object, event.id);
    case "charge.dispute.created":
    case "charge.dispute.closed":
      return handleDisputeEvent(env, event.data.object, event);
    case "invoice.payment_failed":
      return handleInvoicePaymentFailed(env, event.data.object, event.id);
    case "payment_intent.succeeded":
      return isTopup(event.data.object.metadata)
        ? recordTopup(env, event.data.object)
        : Effect.void;
    case "payment_intent.payment_failed":
      return handlePaymentIntentFailed(env, event.data.object);
    default:
      return Effect.void;
  }
};

export const applyStripeEvent = (
  env: AppEnv,
  event: Stripe.Event,
  payments: Layer.Layer<StripePayments> = stripePaymentsLayer(
    env.STRIPE_SECRET_KEY,
  ),
) =>
  inControl(
    env,
    Effect.gen(function* () {
      const billing = yield* Billing;
      if (yield* billing.hasWebhookEvent(event.id)) return;
      yield* dispatchStripeEvent(env, event);
      yield* billing.recordWebhookEvent(event.id, event.type);
    }),
    Layer.mergeAll(
      billingLayer(env, payments),
      payments,
      FeedbackHubService.Live,
    ),
  );

/**
 * The credit purchase that a refund or dispute is about, or undefined when the payment
 * bought something else, such as a subscription.
 */
const findPurchase = (payment: string | { readonly id: string } | null) =>
  Effect.gen(function* () {
    const id = reference(payment);
    if (!id) return undefined;
    const billing = yield* Billing;
    const purchase = yield* billing.findCreditPurchaseByIntent(id);
    if (purchase) return purchase;
    const stripe = yield* StripePayments;
    const { metadata } = yield* stripe.intent(id);
    if (!isTopup(metadata)) return undefined;
    // This event got here before the purchase did. Failing makes Stripe send it again.
    return yield* failure("invalid", "Credit purchase is not recorded yet");
  });

/** Pays off refunded credits that were already used, and freezes or unfreezes the account. */
const settleDebt = (env: AppEnv, tenantId: string) =>
  Effect.gen(function* () {
    const hasOpenDispute = yield* (yield* Billing).hasOpenDispute(tenantId);
    yield* inTenant(
      env,
      tenantId,
      Credits.use((s) => s.settleDebt(hasOpenDispute)),
      Credits.Live,
    );
  });

/** Add bought credits. Stripe can report one payment several times: it still counts once. */
const recordTopup = (
  env: AppEnv,
  payment: {
    readonly id: string | undefined;
    readonly amount_received: number | null;
    readonly metadata: Readonly<Record<string, string | null>>;
  },
) =>
  Effect.gen(function* () {
    const { id, amount_received: amountCents } = payment,
      { tenantId } = payment.metadata,
      credits = Number(payment.metadata.credits);
    if (
      !id ||
      !tenantId ||
      !Number.isSafeInteger(credits) ||
      credits <= 0 ||
      amountCents === null ||
      !Number.isSafeInteger(amountCents) ||
      amountCents <= 0
    )
      return yield* failure("invalid", "Invalid credit purchase");
    const { account } = yield* inTenant(
      env,
      tenantId,
      Credits.use((s) => s.grant(`stripe:${id}`, credits)),
      Credits.Live,
    );
    if (account.frozen) yield* settleDebt(env, tenantId);
    const billing = yield* Billing;
    yield* billing.recordCreditPurchase({
      tenantId,
      paymentIntentId: id,
      credits,
      amountCents,
    });
    yield* billing.settleRecharge(tenantId, id, "idle");
  });

/**
 * Apply what Stripe says about an automatic top-up. Notices use the payment ID, so the
 * sweep and the webhook can both get here and the organization still hears about it once.
 */
const settleRecharge = (
  env: AppEnv,
  tenantId: string,
  intent: BillingPaymentIntent,
) =>
  Effect.gen(function* () {
    const billing = yield* Billing;
    // A bank that wants the customer to confirm shows up as a declined card with this code.
    const needsCustomer =
      intent.status === "requires_action" ||
      (intent.status === "requires_payment_method" &&
        intent.last_payment_error?.code === "authentication_required");
    if (intent.status === "succeeded") yield* recordTopup(env, intent);
    else if (needsCustomer) {
      yield* notify(env, {
        tenantId,
        id: `recharge-confirm:${intent.id}`,
        type: "billing.recharge_requires_action",
      });
      yield* billing.settleRecharge(
        tenantId,
        intent.id,
        "requires_action",
        intent.client_secret,
      );
    } else if (intent.status === "requires_payment_method") {
      yield* notify(env, {
        tenantId,
        id: `recharge-failed:${intent.id}`,
        type: "billing.payment_failed",
      });
      yield* billing.settleRecharge(tenantId, intent.id, "failed");
    } else if (intent.status === "requires_confirmation") {
      // Stripe never got to charge it. Cancel it so it cannot go through late.
      const stripe = yield* StripePayments;
      yield* stripe.cancelIntent(intent.id);
      yield* billing.settleRecharge(tenantId, intent.id, "idle");
    } else if (intent.status === "canceled")
      yield* billing.settleRecharge(tenantId, intent.id, "idle");
    // Any other status means Stripe is still working on it, so look again next time.
  });

/** The payment method to charge while the customer is away. */
const savedPaymentMethod = (tenantId: string) =>
  Effect.gen(function* () {
    const billing = yield* Billing;
    const stripe = yield* StripePayments;
    const [sub] = yield* billing.subscription(tenantId);
    if (sub) {
      const customer = yield* stripe.customer(sub.stripeCustomerId);
      const method = customer.deleted
        ? undefined
        : (reference(customer.invoice_settings.default_payment_method) ??
          (yield* stripe.savedPaymentMethod(customer.id)));
      if (method) return { customer: customer.id, payment_method: method };
    }
    return yield* failure("invalid", "There is no saved payment method");
  });

interface RechargeSweepContext {
  readonly database: DatabaseBinding;
  readonly env: AppEnv;
  readonly unitAmount: number;
  readonly currency: string;
  readonly credits: number;
}

type RechargePreference = Effect.Success<
  ReturnType<typeof Billing.Service.listEnabledRechargePreferences>
>[number];

const monthStartMs = (): number => {
  const month = new Date();
  month.setUTCDate(1);
  month.setUTCHours(0, 0, 0, 0);
  return month.getTime();
};

const findTenantAccount = (
  env: AppEnv,
  database: DatabaseBinding,
  tenantId: string,
) =>
  inTenantDatabase(
    { env, database, tenantId },
    Credits.use((s) => s.findAccount()),
    Credits.Live,
  );

const createRechargeIntent = (
  context: RechargeSweepContext,
  tenantId: string,
  now: number,
) =>
  Effect.gen(function* () {
    const stripe = yield* StripePayments;
    const saved = yield* savedPaymentMethod(tenantId);
    return yield* stripe.createIntent(
      {
        ...saved,
        amount: context.unitAmount,
        currency: context.currency,
        metadata: topupMetadata(tenantId, context.credits),
      },
      `recharge:${tenantId}:${now}`,
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        const billing = yield* Billing;
        // Stripe said no, or there is no card: trying again would change nothing.
        // Any other error can pass, so the next sweep tries again.
        const stop = error.code === "invalid" || error.code === "not_found";
        if (stop) {
          yield* notify(context.env, {
            tenantId,
            id: `recharge-failed:${tenantId}:${now}`,
            type: "billing.payment_failed",
          });
        }
        yield* billing.settleRecharge(tenantId, null, stop ? "failed" : "idle");
        return yield* error;
      }),
    ),
  );

const confirmRechargeIntent = (intentId: string) =>
  Effect.gen(function* () {
    const stripe = yield* StripePayments;
    return yield* stripe.confirmIntent(intentId).pipe(
      // A declined card and a lost answer both fail here. Stripe knows which it was.
      Effect.catch((error) =>
        Effect.map(
          stripe.intent(intentId),
          (latest): BillingPaymentIntent =>
            // Stripe would not even try this card, which is as good as declined.
            error.code === "invalid" && latest.status === "requires_confirmation"
              ? { ...latest, status: "requires_payment_method" }
              : latest,
        ),
      ),
    );
  });

const checkRechargeEligibility = (
  context: RechargeSweepContext,
  pref: RechargePreference,
  now: number,
  monthStart: number,
) =>
  Effect.gen(function* () {
    const billing = yield* Billing;
    const stripe = yield* StripePayments;
    const resolved = yield* resolveTenant(context.env, pref.tenantId).pipe(
      Effect.catchTag("DomainError", () => Effect.succeed(null)),
    );
    if (resolved?.database !== context.database) return false;

    const account = yield* findTenantAccount(
      context.env,
      context.database,
      pref.tenantId,
    );
    if (!account) return false;
    const recent = pref.lastAttemptAt >= now - RECHARGE_COOLDOWN_MS;
    // Another sweep may be charging this organization right now.
    if (pref.status === "processing" && recent) return false;
    if (pref.pendingPaymentIntentId) {
      yield* settleRecharge(
        context.env,
        pref.tenantId,
        yield* stripe.intent(pref.pendingPaymentIntentId),
      );
      return false;
    }
    if (
      account.frozen ||
      account.balance >= pref.threshold ||
      pref.status === "failed" ||
      recent
    )
      return false;
    const spent = yield* billing.monthlySpendCents(pref.tenantId, monthStart);
    return spent + context.unitAmount <= pref.monthlyLimitCents;
  });

const attemptTenantRecharge = (
  context: RechargeSweepContext,
  pref: RechargePreference,
) =>
  Effect.gen(function* () {
    const billing = yield* Billing;
    const now = Date.now();
    const monthStart = monthStartMs();
    const eligible = yield* checkRechargeEligibility(
      context,
      pref,
      now,
      monthStart,
    );
    if (!eligible) return false;
    const claimed = yield* billing.claimRechargeAttempt(pref.tenantId, now);
    if (!claimed) return false;

    // Re-check balance, freeze state, and monthly spend cap after winning the claim.
    const freshAccount = yield* findTenantAccount(
      context.env,
      context.database,
      pref.tenantId,
    );
    const freshSpent = yield* billing.monthlySpendCents(pref.tenantId, monthStart);
    if (
      !freshAccount ||
      freshAccount.frozen ||
      freshAccount.balance >= pref.threshold ||
      freshSpent + context.unitAmount > pref.monthlyLimitCents
    ) {
      yield* billing.settleRecharge(pref.tenantId, null, "idle");
      return false;
    }

    const intent = yield* createRechargeIntent(context, pref.tenantId, now);
    // Save the payment before charging it. Whatever happens next, a later sweep asks
    // Stripe about this same payment and never makes a second one.
    const saved = yield* billing.saveRechargeIntent(pref.tenantId, now, intent.id);
    if (!saved) return false;
    const charged = yield* confirmRechargeIntent(intent.id);
    yield* settleRecharge(context.env, pref.tenantId, charged);
    return true;
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Recharging an organization failed", error).pipe(
        Effect.annotateLogs({ tenantId: pref.tenantId }),
        Effect.as(false),
      ),
    ),
  );

const rechargeSweep = (database: DatabaseBinding, env: AppEnv) =>
  Effect.gen(function* () {
    if (!env.STRIPE_SECRET_KEY || !env.STRIPE_TOPUP_PRICE_ID) return { attempted: 0 };
    const credits = Number(env.STRIPE_TOPUP_CREDITS);
    const stripe = yield* StripePayments;
    if (!Number.isSafeInteger(credits) || credits <= 0) return { attempted: 0 };
    const price = yield* stripe.price(env.STRIPE_TOPUP_PRICE_ID);
    if (!price.unit_amount || !price.active || price.recurring)
      return { attempted: 0 };
    const context: RechargeSweepContext = {
      database,
      env,
      unitAmount: price.unit_amount,
      currency: price.currency,
      credits,
    };
    const stripeLayer = Layer.succeed(StripePayments, stripe);

    return yield* inControl(
      env,
      Effect.gen(function* () {
        const billing = yield* Billing;
        const prefs = yield* billing.listEnabledRechargePreferences();
        let attempted = 0;
        for (const pref of prefs) {
          if (yield* attemptTenantRecharge(context, pref)) attempted++;
        }
        return { attempted };
      }),
      Layer.merge(billingLayer(env, stripeLayer), stripeLayer),
    );
  });

export const sweepRecharge = (
  database: DatabaseBinding,
  env: AppEnv,
  payments: Layer.Layer<StripePayments> = stripePaymentsLayer(
    env.STRIPE_SECRET_KEY,
  ),
) => provideScoped(rechargeSweep(database, env), payments);
