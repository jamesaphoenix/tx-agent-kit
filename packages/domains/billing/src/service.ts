import {
  ControlDatabase,
  attempt,
  failure,
  required,
  type AppEnv,
  recordColumns,
} from "@tx-agent-kit/runtime";
import { and, eq, inArray, isNull, lt, notInArray, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import {
  SubscriptionPublicSchema,
  billingCapabilities,
} from "./api";
import { StripePayments, topupMetadata } from "./payments";
import { billingPreferences, subscriptions } from "./schema";
import {
  billingDisputes,
  creditPurchases,
  webhookEvents,
} from "./schema.internal";

/** The shortest time between two automatic top-ups. It also covers a sweep that died while charging. */
export const RECHARGE_COOLDOWN_MS = 15 * 60_000;

export { billingCapabilities } from "./api";

type SubscriptionState = Pick<
  typeof subscriptions.$inferSelect,
  "stripeSubscriptionId" | "status"
>;

const ENDED = ["canceled", "incomplete_expired"];
/** An `incomplete` subscription never got its first payment, so the customer may start over. */
const NOT_RUNNING = [...ENDED, "incomplete"];

/** True until Stripe can never bill this subscription again. */
export const canStillBill = (sub: SubscriptionState | undefined) =>
  Boolean(sub?.stripeSubscriptionId) && !ENDED.includes(sub?.status ?? "");

/** True while a second subscription would bill the organization twice. */
const isRunning = (sub: SubscriptionState | undefined) =>
  Boolean(sub?.stripeSubscriptionId) && !NOT_RUNNING.includes(sub?.status ?? "");

export const noActiveSubscriptionSql = (tenantId: string) =>
  sql`NOT EXISTS (SELECT 1 FROM ${subscriptions} WHERE tenant_id = ${tenantId} AND stripe_subscription_id IS NOT NULL AND ${notInArray(subscriptions.status, ENDED)})`;

export class BillingConfiguration extends Context.Service<
  BillingConfiguration,
  Pick<
    AppEnv,
    | "STRIPE_SECRET_KEY"
    | "STRIPE_PRICE_ID"
    | "STRIPE_TOPUP_PRICE_ID"
    | "STRIPE_TOPUP_CREDITS"
    | "STRIPE_PUBLISHABLE_KEY"
    | "APP_URL"
  >
>()("@domains/billing/service/BillingConfiguration") {}

export class Billing extends Context.Service<Billing>()(
  "@domains/billing/service/Billing",
  {
    make: Effect.gen(function* () {
      const { client: db } = yield* ControlDatabase;
      const config = yield* BillingConfiguration;
      const payments = yield* StripePayments;
      /** A lost dispute counts too: that money is gone, and the credits it paid for are not. */
      const hasOpenDispute = (tenantId: string) =>
        attempt(() =>
          db
            .select({ status: billingDisputes.status })
            .from(billingDisputes)
            .where(eq(billingDisputes.tenantId, tenantId)),
        ).pipe(
          Effect.map((rows) =>
            rows.some(
              (d) => d.status !== "won" && d.status !== "warning_closed",
            ),
          ),
        );
      const findSubscription = (tenantId: string) =>
        attempt(() =>
          db
            .select()
            .from(subscriptions)
            .where(eq(subscriptions.tenantId, tenantId)),
        ).pipe(Effect.map((rows) => rows[0]));

      const ensureBillingCustomer = (
        tenantId: string,
        existing: typeof subscriptions.$inferSelect | undefined,
      ) =>
        Effect.gen(function* () {
          if (existing) return existing;
          const customer = yield* payments.createCustomer(
            { metadata: { tenantId } },
            `customer:${tenantId}`,
          );
          yield* attempt(() =>
            db
              .insert(subscriptions)
              .values({
                tenantId,
                stripeCustomerId: customer.id,
                updatedAt: 0,
              })
              .onConflictDoNothing(),
          );
          return yield* required(
            yield* findSubscription(tenantId),
            "Subscription record was not created.",
          );
        });

      const startCheckoutSession = (input: {
        readonly mode: "checkout" | "topup";
        readonly tenantId: string;
        readonly customerId: string;
        readonly price: string | undefined;
        readonly root: string;
      }) =>
        Effect.gen(function* () {
          const credits = Number(config.STRIPE_TOPUP_CREDITS);
          if (
            input.mode === "topup" &&
            (!Number.isSafeInteger(credits) || credits <= 0)
          )
            return yield* failure(
              "unavailable",
              "Configure a positive credit quantity for the top-up price.",
            );
          const resolvedPrice = yield* required(
            input.price,
            "Billing price is not configured.",
          );
          const modeFields =
            input.mode === "topup"
              ? {
                  mode: "payment" as const,
                  metadata: topupMetadata(input.tenantId, credits),
                  payment_intent_data: {
                    metadata: topupMetadata(input.tenantId, credits),
                    setup_future_usage: "off_session" as const,
                  },
                }
              : {
                  mode: "subscription" as const,
                  subscription_data: { metadata: { tenantId: input.tenantId } },
                };
          const session = yield* payments.createCheckoutSession({
            ...modeFields,
            customer: input.customerId,
            line_items: [{ price: resolvedPrice, quantity: 1 }],
            client_reference_id: input.tenantId,
            success_url: `${input.root}&checkout=success`,
            cancel_url: input.root,
          });
          if (!session.url)
            return yield* failure("unavailable", "Checkout did not return a URL.");
          return { url: session.url };
        });

      return {
        capabilities: (tenantId: string) =>
          Effect.gen(function* () {
            const sub = yield* findSubscription(tenantId);
            const available = billingCapabilities(
              {
                ...(config.STRIPE_SECRET_KEY !== undefined
                  ? { secret: config.STRIPE_SECRET_KEY }
                  : {}),
                ...(config.STRIPE_PRICE_ID !== undefined
                  ? { priceId: config.STRIPE_PRICE_ID }
                  : {}),
                ...(config.STRIPE_TOPUP_PRICE_ID !== undefined
                  ? { topupPriceId: config.STRIPE_TOPUP_PRICE_ID }
                  : {}),
                ...(config.STRIPE_TOPUP_CREDITS !== undefined
                  ? { topupCredits: config.STRIPE_TOPUP_CREDITS }
                  : {}),
              },
              sub?.stripeCustomerId,
            );
            return {
              ...available,
              checkoutAvailable: available.checkoutAvailable && !isRunning(sub),
            };
          }),
        checkout: (
          tenantId: string,
          mode: "checkout" | "portal" | "topup",
        ) =>
          Effect.gen(function* () {
            const price =
              mode === "topup"
                ? config.STRIPE_TOPUP_PRICE_ID
                : config.STRIPE_PRICE_ID;
            if (!config.STRIPE_SECRET_KEY || (mode !== "portal" && !price))
              return yield* failure(
                "unavailable",
                "Billing is not configured. Add the Stripe key and price IDs. On your own machine, also set LOCAL_EXTERNAL_EFFECTS=true.",
              );
            if (mode === "topup" && (yield* hasOpenDispute(tenantId)))
              return yield* failure(
                "conflict",
                "A payment is disputed, so new credits could not be used. Please contact support.",
              );
            const sub = yield* findSubscription(tenantId);
            if (mode === "portal" && !sub)
              return yield* failure(
                "conflict",
                "No billing customer exists yet. Choose a plan first.",
              );
            if (mode === "checkout" && isRunning(sub))
              return yield* failure(
                "conflict",
                "This organization already has a subscription. Change it under Manage subscription.",
              );
            const activeSub = yield* ensureBillingCustomer(tenantId, sub);
            const root = `${config.APP_URL}/billing?org=${encodeURIComponent(tenantId)}`;
            if (mode === "portal") {
              const portal = yield* payments.createPortalSession({
                customer: activeSub.stripeCustomerId,
                return_url: root,
              });
              return { url: portal.url };
            }
            return yield* startCheckoutSession({
              mode,
              tenantId,
              customerId: activeSub.stripeCustomerId,
              price,
              root,
            });
          }),
        recharge: (tenantId: string) =>
          Effect.gen(function* () {
            yield* attempt(() =>
              db
                .insert(billingPreferences)
                .values({ tenantId })
                .onConflictDoNothing(),
            );
            const [row] = yield* attempt(() =>
              db
                .select()
                .from(billingPreferences)
                .where(eq(billingPreferences.tenantId, tenantId)),
            );
            return yield* required(row, "Billing preferences not found.");
          }),
        updateRecharge: (
          tenantId: string,
          i: {
            enabled: boolean;
            threshold: number;
            monthlyLimitCents: number;
          },
        ) =>
          Effect.gen(function* () {
            if (
              i.enabled &&
              (!config.STRIPE_SECRET_KEY || !config.STRIPE_TOPUP_PRICE_ID)
            )
              return yield* failure(
                  "unavailable",
                  "Configure billing and the top-up price before enabling recharge.",
                );
            yield* attempt(() =>
              db
                .insert(billingPreferences)
                .values({
                  tenantId,
                  enabled: i.enabled,
                  threshold: i.threshold,
                  monthlyLimitCents: i.monthlyLimitCents,
                })
                .onConflictDoUpdate({
                  target: billingPreferences.tenantId,
                  set: {
                    enabled: i.enabled,
                    threshold: i.threshold,
                    monthlyLimitCents: i.monthlyLimitCents,
                    status: sql`CASE WHEN ${billingPreferences.status} = 'failed' AND ${billingPreferences.pendingPaymentIntentId} IS NULL THEN 'idle' ELSE ${billingPreferences.status} END`,
                  },
                }),
            );
            return { ok: true };
          }),
        disableRecharge: (tenantId: string) =>
          attempt(() =>
            db
              .update(billingPreferences)
              .set({ enabled: false })
              .where(eq(billingPreferences.tenantId, tenantId)),
          ).pipe(Effect.asVoid),
        publicKey: () =>
          Effect.succeed({ key: config.STRIPE_PUBLISHABLE_KEY ?? null }),
        history: (tenantId: string) =>
          Effect.gen(function* () {
            if (!config.STRIPE_SECRET_KEY) return [];
            const [sub] = yield* attempt(() =>
              db
                .select()
                .from(subscriptions)
                .where(eq(subscriptions.tenantId, tenantId)),
            );
            if (!sub) return [];
            const invoices = yield* payments.listInvoices(sub.stripeCustomerId);
            return invoices.map((x) => ({
              id: x.id,
              status: x.status,
              amount: x.amount_paid,
              currency: x.currency,
              url: x.hosted_invoice_url ?? null,
              createdAt: x.created * 1000,
            }));
          }),
        subscription: (tenantId: string) =>
          attempt(() =>
            db
              .select()
              .from(subscriptions)
              .where(eq(subscriptions.tenantId, tenantId))
              .limit(1),
          ),
        subscriptionPublic: (tenantId: string) =>
          attempt(() =>
            db
              .select(recordColumns(subscriptions, SubscriptionPublicSchema))
              .from(subscriptions)
              .where(eq(subscriptions.tenantId, tenantId))
              .limit(1),
          ),
        hasWebhookEvent: (eventId: string) =>
          attempt(() =>
            db
              .select({ id: webhookEvents.id })
              .from(webhookEvents)
              .where(eq(webhookEvents.id, eventId))
              .limit(1),
          ).pipe(Effect.map((rows) => rows.length > 0)),
        recordWebhookEvent: (eventId: string, type: string) =>
          attempt(() =>
            db
              .insert(webhookEvents)
              .values({ id: eventId, type, createdAt: Date.now() })
              .onConflictDoNothing(),
          ).pipe(Effect.asVoid),
        upsertSubscription: (input: {
          readonly tenantId: string;
          readonly stripeCustomerId: string;
          readonly stripeSubscriptionId: string;
          readonly status: string;
          readonly priceId: string | null;
          readonly updatedAt: number;
        }) =>
          attempt(() => {
            const changed = {
              stripeSubscriptionId: input.stripeSubscriptionId,
              status: input.status,
              priceId: input.priceId,
              updatedAt: input.updatedAt,
            };
            // Stripe's times are whole seconds. Within one, `incomplete` comes first and `canceled` last.
            const newer = sql`(${subscriptions.updatedAt} < ${changed.updatedAt} OR (${subscriptions.updatedAt} = ${changed.updatedAt} AND (${subscriptions.status} = 'incomplete' OR ${changed.status} = 'canceled')))`;
            const sameOrNoneRunning = sql`(${subscriptions.stripeSubscriptionId} IS NULL OR ${subscriptions.stripeSubscriptionId} = ${changed.stripeSubscriptionId} OR ${inArray(subscriptions.status, NOT_RUNNING)})`;
            return db
              .insert(subscriptions)
              .values({
                tenantId: input.tenantId,
                stripeCustomerId: input.stripeCustomerId,
                ...changed,
              })
              .onConflictDoUpdate({
                target: subscriptions.tenantId,
                set: changed,
                // An abandoned Checkout expires a day later. It must not hide the one that runs.
                setWhere: isRunning(changed)
                  ? newer
                  : sql`${newer} AND ${sameOrNoneRunning}`,
              })
              .returning({ tenantId: subscriptions.tenantId });
          }).pipe(Effect.map((rows) => rows.length > 0)),
        findSubscriptionByCustomer: (stripeCustomerId: string) =>
          attempt(() =>
            db
              .select()
              .from(subscriptions)
              .where(eq(subscriptions.stripeCustomerId, stripeCustomerId))
              .limit(1),
          ).pipe(Effect.map((rows) => rows[0])),
        recordCreditPurchase: (input: {
          readonly tenantId: string;
          readonly paymentIntentId: string;
          readonly credits: number;
          readonly amountCents: number;
        }) =>
          attempt(() =>
            db
              .insert(creditPurchases)
              .values({
                id: input.paymentIntentId,
                tenantId: input.tenantId,
                paymentIntentId: input.paymentIntentId,
                credits: input.credits,
                amountCents: input.amountCents,
                createdAt: Date.now(),
              })
              .onConflictDoNothing(),
          ).pipe(Effect.asVoid),
        findCreditPurchaseByIntent: (paymentIntentId: string) =>
          attempt(() =>
            db
              .select()
              .from(creditPurchases)
              .where(eq(creditPurchases.paymentIntentId, paymentIntentId))
              .limit(1),
          ).pipe(Effect.map((rows) => rows[0])),
        recordPurchaseRefund: (purchaseId: string, refundedCents: number) =>
          attempt(() =>
            db
              .update(creditPurchases)
              .set({ refundedCents })
              .where(
                and(
                  eq(creditPurchases.id, purchaseId),
                  lt(creditPurchases.refundedCents, refundedCents),
                ),
              ),
          ).pipe(Effect.asVoid),
        monthlySpendCents: (tenantId: string, sinceMs: number) =>
          attempt(() =>
            db
              .select({
                total:
                  sql<number>`coalesce(sum(${creditPurchases.amountCents}),0)`.mapWith(
                    Number,
                  ),
              })
              .from(creditPurchases)
              .where(
                and(
                  eq(creditPurchases.tenantId, tenantId),
                  sql`${creditPurchases.createdAt} >= ${sinceMs}`,
                ),
              ),
          ).pipe(Effect.map((rows) => rows[0]?.total ?? 0)),
        recordDispute: (input: {
          readonly id: string;
          readonly tenantId: string;
          readonly status: string;
        }) =>
          attempt(() =>
            db
              .insert(billingDisputes)
              .values({
                id: input.id,
                tenantId: input.tenantId,
                status: input.status,
                createdAt: Date.now(),
              })
              .onConflictDoUpdate({
                target: billingDisputes.id,
                set: { status: input.status },
                setWhere: sql`${billingDisputes.status} not in ('won','lost','warning_closed')`,
              }),
          ).pipe(Effect.asVoid),
        hasOpenDispute,
        listEnabledRechargePreferences: () =>
          attempt(() =>
            db
              .select()
              .from(billingPreferences)
              .where(eq(billingPreferences.enabled, true)),
          ),
        claimRechargeAttempt: (tenantId: string, now: number) =>
          attempt(() =>
            db
              .update(billingPreferences)
              .set({ lastAttemptAt: now, status: "processing" })
              .where(
                and(
                  eq(billingPreferences.tenantId, tenantId),
                  eq(billingPreferences.enabled, true),
                  isNull(billingPreferences.pendingPaymentIntentId),
                  inArray(billingPreferences.status, ["idle", "processing"]),
                  lt(
                    billingPreferences.lastAttemptAt,
                    now - RECHARGE_COOLDOWN_MS,
                  ),
                ),
              )
              .returning({ tenantId: billingPreferences.tenantId }),
          ).pipe(Effect.map((rows) => rows.length > 0)),
        /**
         * Save which payment this claim is about to charge. False means the claim is gone,
         * or automatic top-up was turned off, so the payment must not be charged.
         */
        saveRechargeIntent: (
          tenantId: string,
          claimedAt: number,
          paymentIntentId: string,
        ) =>
          attempt(() =>
            db
              .update(billingPreferences)
              .set({ pendingPaymentIntentId: paymentIntentId })
              .where(
                and(
                  eq(billingPreferences.tenantId, tenantId),
                  eq(billingPreferences.enabled, true),
                  isNull(billingPreferences.pendingPaymentIntentId),
                  eq(billingPreferences.status, "processing"),
                  eq(billingPreferences.lastAttemptAt, claimedAt),
                ),
              )
              .returning({ tenantId: billingPreferences.tenantId }),
          ).pipe(Effect.map((rows) => rows.length > 0)),
        /**
         * End or pause an automatic top-up. It only touches the payment the caller means,
         * or with null a claim that has no payment yet, so a late answer changes nothing.
         */
        settleRecharge: (
          tenantId: string,
          paymentIntentId: string | null,
          status: "idle" | "failed" | "requires_action",
          clientSecret: string | null = null,
        ) =>
          attempt(() =>
            db
              .update(billingPreferences)
              .set({
                status,
                pendingPaymentIntentId:
                  status === "requires_action" ? paymentIntentId : null,
                clientSecret,
              })
              .where(
                and(
                  eq(billingPreferences.tenantId, tenantId),
                  paymentIntentId === null
                    ? and(
                        isNull(billingPreferences.pendingPaymentIntentId),
                        eq(billingPreferences.status, "processing"),
                      )
                    : eq(
                        billingPreferences.pendingPaymentIntentId,
                        paymentIntentId,
                      ),
                ),
              ),
          ).pipe(Effect.asVoid),
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}
