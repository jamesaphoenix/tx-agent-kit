import {
  Billing,
  RECHARGE_COOLDOWN_MS,
  StripePayments,
  stripePaymentsLayer,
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

type ChargeWithInvoice = Stripe.Charge & {
  readonly invoice?: string | { readonly id: string } | null;
};

const isCreditKind = (kind: string | undefined) =>
  kind === "credits" || kind === "recharge";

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
        ) {
          const tenantId = session.client_reference_id,
            credits = Number(session.metadata.credits),
            paymentIntentId = reference(session.payment_intent);
          if (
            !tenantId ||
            !paymentIntentId ||
            !Number.isSafeInteger(credits) ||
            credits <= 0 ||
            !Number.isSafeInteger(session.amount_total) ||
            session.amount_total === null ||
            session.amount_total <= 0
          )
            return yield* failure("invalid", "Invalid credit purchase metadata");
          yield* inTenant(
            env,
            tenantId,
            Effect.flatMap(Credits, (s) =>
              s.grant(`stripe:${paymentIntentId}`, credits),
            ),
            Credits.Live,
          );
          yield* billing.recordCreditPurchase({
            id: session.id,
            tenantId,
            paymentIntentId,
            credits,
            amountCents: session.amount_total,
          });
        }
      } else if (event.type === "charge.refunded") {
        const charge: ChargeWithInvoice = event.data.object;
        const paymentIntentId = reference(charge.payment_intent);
        const purchase = paymentIntentId
          ? yield* billing.findCreditPurchaseByIntent(paymentIntentId)
          : undefined;
        if (!purchase) {
          const kind = charge.metadata?.kind;
          const isNonCreditCharge =
            Boolean(charge.invoice) ||
            !paymentIntentId ||
            (kind !== undefined && !isCreditKind(kind));
          if (isNonCreditCharge) {
            // Subscription/invoice or non-credit charge refund: acknowledge cleanly instead of retrying.
            yield* billing.recordWebhookEvent(event.id, event.type);
            return;
          }
          // Refund may precede checkout delivery. Retry instead of acknowledging and losing it.
          return yield* failure("invalid", "Refund purchase is not recorded yet");
        }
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
        const paymentIntentId = reference(dispute.payment_intent);
        const purchase = paymentIntentId
          ? yield* billing.findCreditPurchaseByIntent(paymentIntentId)
          : undefined;
        if (!purchase) {
          const expandedCharge: ChargeWithInvoice | undefined =
            typeof dispute.charge === "object" && dispute.charge !== null
              ? dispute.charge
              : undefined;
          const disputeKind = dispute.metadata?.kind;
          const chargeKind = expandedCharge?.metadata?.kind;
          const isNonCreditDispute =
            !paymentIntentId ||
            Boolean(expandedCharge?.invoice) ||
            (disputeKind !== undefined && !isCreditKind(disputeKind)) ||
            (chargeKind !== undefined && !isCreditKind(chargeKind));
          if (isNonCreditDispute) {
            yield* billing.recordWebhookEvent(event.id, event.type);
            return;
          }
          return yield* failure("invalid", "Disputed purchase is not recorded yet");
        }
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
        if (intent.metadata.kind === "recharge") {
          yield* recordRecharge(env, intent);
        }
      } else if (event.type === "payment_intent.payment_failed") {
        const { id, metadata } = event.data.object;
        if (metadata.kind === "recharge" && metadata.tenantId) {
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

const recordRecharge = (
  env: EdgeEnv,
  intent: Pick<
    Stripe.PaymentIntent,
    "id" | "status" | "amount_received" | "metadata"
  >,
) =>
  Effect.gen(function* () {
    if (intent.status !== "succeeded")
      return yield* failure("invalid", "Recharge has not completed");
    const tenantId = intent.metadata.tenantId,
      credits = Number(intent.metadata.credits);
    if (
      !tenantId ||
      !Number.isSafeInteger(credits) ||
      credits <= 0 ||
      !Number.isSafeInteger(intent.amount_received) ||
      intent.amount_received <= 0
    )
      return yield* failure("invalid", "Recharge metadata invalid");
    yield* inTenant(
      env,
      tenantId,
      Effect.flatMap(Credits, (s) => s.grant(`stripe:${intent.id}`, credits)),
      Credits.Live,
    );
    const billing = yield* Billing;
    yield* billing.recordCreditPurchase({
      id: intent.id,
      tenantId,
      paymentIntentId: intent.id,
      credits,
      amountCents: intent.amount_received,
    });
    yield* billing.settleRecharge(tenantId, intent.id, "idle");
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
    if (intent.status === "succeeded") yield* recordRecharge(env, intent);
    else if (intent.status === "requires_action") {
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
            const [sub] = yield* billing.subscription(pref.tenantId);
            if (!sub) return false;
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

            const customer = yield* stripe
              .customer(sub.stripeCustomerId)
              .pipe(
                Effect.tapError(() =>
                  billing.settleRecharge(pref.tenantId, null, "idle").pipe(Effect.ignore),
                ),
              );
            if (customer.deleted) {
              yield* billing
                .settleRecharge(pref.tenantId, null, "idle")
                .pipe(Effect.ignore);
              return yield* failure("invalid", "Billing customer deleted");
            }
            const method = reference(
              customer.invoice_settings.default_payment_method,
            );
            if (!method) {
              yield* billing
                .settleRecharge(pref.tenantId, null, "idle")
                .pipe(Effect.ignore);
              return yield* failure(
                "invalid",
                "Save a default payment method in the billing portal first",
              );
            }
            const intent = yield* stripe.createIntent(
              {
                customer: customer.id,
                payment_method: method,
                amount: unitAmount,
                currency: price.currency,
                metadata: {
                  kind: "recharge",
                  tenantId: pref.tenantId,
                  credits: String(credits),
                },
              },
              `recharge:${pref.tenantId}:${now}`,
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
              Effect.catch(() => stripe.intent(intent.id)),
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
