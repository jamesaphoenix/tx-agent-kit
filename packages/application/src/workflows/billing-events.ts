import {
  Billing,
  RECHARGE_COOLDOWN_MS,
  StripePayments,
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
  shardBindings,
  type DatabaseBinding,
  type EdgeEnv,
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

const notify = (
  env: EdgeEnv,
  tenantId: string,
  id: string,
  type: string,
  payload: JsonObject = {},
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

export const applyStripeEvent = (
  env: EdgeEnv,
  event: Stripe.Event,
  payments: Layer.Layer<StripePayments> = stripePaymentsLayer(
    env.STRIPE_SECRET_KEY,
  ),
) =>
  inControl(
    env,
    Effect.gen(function* () {
      const billing = yield* Billing;
      const stripe = yield* StripePayments;
      if (yield* billing.hasWebhookEvent(event.id)) return;
      if (
        event.type.startsWith("customer.subscription.") &&
        event.data.object.object === "subscription"
      ) {
        const sub = event.data.object,
          tenantId = sub.metadata.tenantId;
        if (!tenantId)
          return yield* failure("invalid", "Subscription organization metadata missing");
        const accepted = yield* billing.upsertSubscription({
          tenantId,
          stripeCustomerId: typeof sub.customer === "string" ? sub.customer : sub.customer.id,
          stripeSubscriptionId: sub.id,
          status: sub.status,
          priceId: sub.items.data[0]?.price.id ?? null,
          updatedAt: event.created * 1000,
        });
        const details = sub.cancellation_details;
        const hasCancellationDetails = Boolean(
          details &&
            (details.reason !== null ||
              details.feedback !== null ||
              details.comment !== null),
        );
        if (
          hasCancellationDetails ||
          sub.status === "canceled" ||
          sub.cancel_at_period_end
        ) {
          const feedbackHub = yield* FeedbackHubService;
          yield* feedbackHub.recordCancellationFeedback({
            stripeSubscriptionId: sub.id,
            organizationId: tenantId,
            userId: sub.metadata.userId ?? null,
            reason: details?.reason ?? null,
            feedback: details?.feedback ?? null,
            comment: details?.comment ?? null,
            canceledAt: sub.canceled_at
              ? sub.canceled_at * 1000
              : sub.status === "canceled"
                ? event.created * 1000
                : null,
          });
        }
        // Keyed by subscription, so status flaps and renewals never repeat it.
        // The age limit keeps long-standing subscribers from being thanked on their next webhook.
        if (
          accepted &&
          (sub.status === "active" || sub.status === "trialing") &&
          event.created - sub.created < NEW_SUBSCRIPTION_SECONDS
        )
          yield* notify(
            env,
            tenantId,
            `${sub.id}:started`,
            "billing.subscription_started",
          );
        if (accepted && sub.status === "canceled")
          yield* notify(
            env,
            tenantId,
            event.id,
            "billing.subscription_cancelled",
          );
      } else if (
        event.type === "checkout.session.completed" ||
        event.type === "checkout.session.async_payment_succeeded"
      ) {
        const session = event.data.object;
        if (
          session.mode === "payment" &&
          session.payment_status === "paid" &&
          session.metadata?.kind === "credits"
        )
          yield* recordTopup(env, {
            id: reference(session.payment_intent),
            amount_received: session.amount_total,
            metadata: {
              ...session.metadata,
              tenantId: session.client_reference_id,
            },
          });
      } else if (event.type === "charge.refunded") {
        const charge = event.data.object;
        const purchase = yield* findPurchase(charge.payment_intent);
        if (!purchase)
          return yield* billing.recordWebhookEvent(event.id, event.type);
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
        yield* notify(
          env,
          purchase.tenantId,
          event.id,
          "billing.credits_refunded",
          {
            credits: target,
          },
        );
      } else if (
        event.type === "charge.dispute.created" ||
        event.type === "charge.dispute.closed"
      ) {
        const dispute = event.data.object;
        const purchase = yield* findPurchase(dispute.payment_intent);
        if (!purchase)
          return yield* billing.recordWebhookEvent(event.id, event.type);
        yield* billing.recordDispute({
          id: dispute.id,
          tenantId: purchase.tenantId,
          status: dispute.status,
        });
        const hasOpenDispute = yield* billing.hasOpenDispute(purchase.tenantId);
        yield* inTenant(
          env,
          purchase.tenantId,
          Credits.use((s) => s.syncFreezeState(hasOpenDispute)),
          Credits.Live,
        );
        yield* notify(
          env,
          purchase.tenantId,
          event.id,
          event.type === "charge.dispute.created"
            ? "billing.dispute_created"
            : "billing.dispute_resolved",
        );
      } else if (event.type === "invoice.payment_failed") {
        const invoice = event.data.object;
        const sub = yield* billing.findSubscriptionByCustomer(
          reference(invoice.customer) ?? "",
        );
        if (sub)
          yield* notify(env, sub.tenantId, event.id, "billing.payment_failed");
      } else if (event.type === "payment_intent.succeeded") {
        const intent = event.data.object;
        if (intent.metadata.kind === "credits")
          yield* recordTopup(env, intent);
      } else if (event.type === "payment_intent.payment_failed") {
        const { id, metadata } = event.data.object;
        if (metadata.kind === "credits" && metadata.tenantId) {
          const recharge = yield* billing.recharge(metadata.tenantId);
          // Events can arrive late, so act on what Stripe says now.
          if (recharge.pendingPaymentIntentId === id)
            yield* settleRecharge(
              env,
              metadata.tenantId,
              yield* stripe.intent(id),
            );
        }
      }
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
    if (metadata.kind !== "credits") return undefined;
    // This event got here before the purchase did. Failing makes Stripe send it again.
    return yield* failure("invalid", "Credit purchase is not recorded yet");
  });

/** Add bought credits. Stripe can report one payment several times: it still counts once. */
const recordTopup = (
  env: EdgeEnv,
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
    yield* inTenant(
      env,
      tenantId,
      Credits.use((s) => s.grant(`stripe:${id}`, credits)),
      Credits.Live,
    );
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
  env: EdgeEnv,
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
      yield* notify(
        env,
        tenantId,
        `recharge-confirm:${intent.id}`,
        "billing.recharge_requires_action",
      );
      yield* billing.settleRecharge(
        tenantId,
        intent.id,
        "requires_action",
        intent.client_secret,
      );
    } else if (intent.status === "requires_payment_method") {
      yield* notify(
        env,
        tenantId,
        `recharge-failed:${intent.id}`,
        "billing.payment_failed",
      );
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

export const rechargeSweep = (
  database: DatabaseBinding,
  env: EdgeEnv,
  databaseId?: string | readonly string[],
) =>
  Effect.gen(function* () {
    if (
      !env.STRIPE_SECRET_KEY ||
      !env.STRIPE_TOPUP_PRICE_ID ||
      (env.ENVIRONMENT === "local" && env.LOCAL_EXTERNAL_EFFECTS !== "true")
    )
      return { attempted: 0 };
    const credits = Number(env.STRIPE_TOPUP_CREDITS);
    const stripe = yield* StripePayments;
    if (!Number.isSafeInteger(credits) || credits <= 0) return { attempted: 0 };
    const priceId = env.STRIPE_TOPUP_PRICE_ID;
    const price = yield* stripe.price(priceId);
    if (!price.unit_amount || !price.active || price.recurring)
      return { attempted: 0 };
    const unitAmount = price.unit_amount;
    const stripeLayer = Layer.succeed(StripePayments, stripe);
    const shards = shardBindings(env);
    const allowedDatabaseIds: ReadonlySet<string> | undefined =
      databaseId === undefined
        ? undefined
        : typeof databaseId === "string"
          ? shards[databaseId] === database
            ? new Set(
                Object.entries(shards)
                  .filter(([, binding]) => binding === database)
                  .map(([id]) => id),
              )
            : new Set([databaseId])
          : new Set(databaseId);

    return yield* inControl(
      env,
      Effect.gen(function* () {
        const billing = yield* Billing;
        const prefs = yield* billing.listEnabledRechargePreferences();
        let attempted = 0;
        for (const pref of prefs) {
          const didAttempt = yield* Effect.gen(function* () {
            const resolved = yield* resolveTenant(env, pref.tenantId).pipe(
              Effect.catchTag("DomainError", () => Effect.succeed(null)),
            );
            if (!resolved) return false;
            if (
              allowedDatabaseIds !== undefined
                ? !allowedDatabaseIds.has(resolved.placement.databaseId)
                : resolved.database !== database
            )
              return false;

            const account = yield* inTenantDatabase(
              env,
              resolved.database,
              pref.tenantId,
              Credits.use((s) => s.findAccount()),
              Credits.Live,
            );
            if (!account) return false;
            const now = Date.now(),
              recent = pref.lastAttemptAt >= now - RECHARGE_COOLDOWN_MS;
            // Another sweep may be charging this organization right now.
            if (pref.status === "processing" && recent) return false;
            if (pref.pendingPaymentIntentId) {
              yield* settleRecharge(
                env,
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
            const month = new Date();
            month.setUTCDate(1);
            month.setUTCHours(0, 0, 0, 0);
            const spent = yield* billing.monthlySpendCents(
              pref.tenantId,
              month.getTime(),
            );
            if (spent + unitAmount > pref.monthlyLimitCents) return false;
            const claimed = yield* billing.claimRechargeAttempt(
              pref.tenantId,
              now,
            );
            if (!claimed) return false;

            // Re-check balance, freeze state, and monthly spend cap after winning the claim.
            const freshAccount = yield* inTenantDatabase(
              env,
              resolved.database,
              pref.tenantId,
              Credits.use((s) => s.findAccount()),
              Credits.Live,
            );
            const freshSpent = yield* billing.monthlySpendCents(
              pref.tenantId,
              month.getTime(),
            );
            if (
              !freshAccount ||
              freshAccount.frozen ||
              freshAccount.balance >= pref.threshold ||
              freshSpent + unitAmount > pref.monthlyLimitCents
            ) {
              yield* billing.settleRecharge(pref.tenantId, null, "idle");
              return false;
            }

            const intent = yield* Effect.gen(function* () {
              const saved = yield* savedPaymentMethod(pref.tenantId);
              return yield* stripe.createIntent(
                {
                  ...saved,
                  amount: unitAmount,
                  currency: price.currency,
                  metadata: topupMetadata(pref.tenantId, credits),
                },
                `recharge:${pref.tenantId}:${now}`,
              );
            }).pipe(
              Effect.catch((error) =>
                Effect.gen(function* () {
                  // Stripe said no, or there is no card: trying again would change nothing.
                  // Any other error can pass, so the next sweep tries again.
                  const stop =
                    error.code === "invalid" || error.code === "not_found";
                  if (stop)
                    yield* notify(
                      env,
                      pref.tenantId,
                      `recharge-failed:${pref.tenantId}:${now}`,
                      "billing.payment_failed",
                    );
                  yield* billing.settleRecharge(
                    pref.tenantId,
                    null,
                    stop ? "failed" : "idle",
                  );
                  return yield* Effect.fail(error);
                }),
              ),
            );
            // Save the payment before charging it. Whatever happens next, a later sweep asks
            // Stripe about this same payment and never makes a second one.
            const saved = yield* billing.saveRechargeIntent(
              pref.tenantId,
              now,
              intent.id,
            );
            if (!saved) return false;
            const charged = yield* stripe.confirmIntent(intent.id).pipe(
              // A declined card and a lost answer both fail here. Stripe knows which it was.
              Effect.catch((error) =>
                Effect.map(
                  stripe.intent(intent.id),
                  (latest): BillingPaymentIntent =>
                    // Stripe would not even try this card, which is as good as declined.
                    error.code === "invalid" &&
                    latest.status === "requires_confirmation"
                      ? { ...latest, status: "requires_payment_method" }
                      : latest,
                ),
              ),
            );
            yield* settleRecharge(env, pref.tenantId, charged);
            return true;
          }).pipe(
            Effect.catch((error) =>
              Effect.logWarning("Recharge sweep failed for tenant", {
                tenantId: pref.tenantId,
                error: error.message,
              }).pipe(Effect.as(false)),
            ),
          );
          if (didAttempt) attempted++;
        }
        return { attempted };
      }),
      Layer.merge(billingLayer(env, stripeLayer), stripeLayer),
    );
  });

export const sweepRecharge = (
  database: DatabaseBinding,
  env: EdgeEnv,
  payments: Layer.Layer<StripePayments> = stripePaymentsLayer(
    env.STRIPE_SECRET_KEY,
  ),
  databaseId?: string | readonly string[],
) => provideScoped(rechargeSweep(database, env, databaseId), payments);
