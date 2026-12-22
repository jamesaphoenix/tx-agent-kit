import type { BillingPaymentIntent } from "@tx-agent-kit/billing";
import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import type Stripe from "stripe";
import { expect, it } from "vitest";
import { createApplication } from "./application";
import { applyStripeEvent, recordRecharge } from "./billing-events";
import { stripeEvent } from "./testing";
/** Stripe stores metadata values as strings and drops null keys. */
const receivedMetadata = (params: Stripe.PaymentIntentCreateParams): Stripe.Metadata =>
  Object.fromEntries(
    Object.entries(params.metadata ?? {}).flatMap(([key, value]) =>
      value === null ? [] : [[key, String(value)]],
    ),
  );

const fixture = async () => {
  const app = createApplication(env),
    login = await app.auth.api.signUpEmail({
      body: {
        email: crypto.randomUUID() + "@example.test",
        name: "Billing",
        password: "billing-test-password-123",
      },
    }),
    actor = {
      userId: login.user.id,
      headers: new Headers({ authorization: "Bearer " + login.token }),
    };
  const org = await run(
    app.execute(
      "createOrganization",
      { name: "Billing", slug: crypto.randomUUID() },
      actor,
    ),
  );
  return { app, actor, id: org.id };
};
const event = (type: Stripe.Event.Type, data: object, created = 100) =>
  run(stripeEvent(type, data, created));
it("ignores older subscription deliveries and retains canceled state for timestamp ties", async () => {
  const { id } = await fixture();
  const sub = {
    object: "subscription",
    id: "sub_" + id,
    customer: "cus_" + id,
    metadata: { tenantId: id },
    items: { data: [{ price: { id: "price_test" } }] },
  };
  await run(
    applyStripeEvent(
      env,
      await event("customer.subscription.updated", { ...sub, status: "active" }, 200),
    ),
  );
  await run(
    applyStripeEvent(
      env,
      await event(
        "customer.subscription.updated",
        { ...sub, status: "trialing" },
        100,
      ),
    ),
  );
  expect(
    (
      await env.CONTROL_DB.prepare(
        "SELECT status FROM subscriptions WHERE tenant_id = ?",
      )
        .bind(id)
        .first<{
          status: string;
        }>()
    )?.status,
  ).toBe("active");
  await run(
    applyStripeEvent(
      env,
      await event(
        "customer.subscription.deleted",
        { ...sub, status: "canceled" },
        200,
      ),
    ),
  );
  await run(
    applyStripeEvent(
      env,
      await event("customer.subscription.updated", { ...sub, status: "active" }, 200),
    ),
  );
  expect(
    (
      await env.CONTROL_DB.prepare(
        "SELECT status FROM subscriptions WHERE tenant_id = ?",
      )
        .bind(id)
        .first<{
          status: string;
        }>()
    )?.status,
  ).toBe("canceled");
});
it("grants a paid purchase once, reverses partial refunds cumulatively and ignores stale refunds", async () => {
  const { id, app, actor } = await fixture(),
    pi = "pi_" + id;
  const purchase = await event("checkout.session.completed", {
    id: "cs_" + id,
    mode: "payment",
    payment_status: "paid",
    metadata: { kind: "credits", credits: "100" },
    client_reference_id: id,
    payment_intent: pi,
    amount_total: 1000,
  });
  await Promise.all([
    run(applyStripeEvent(env, purchase)),
    run(applyStripeEvent(env, purchase)),
  ]);
  expect(
    (await run(app.execute("getCreditAccount", { tenantId: id }, actor)))
      .balance,
  ).toBe(100);
  const charge = { id: "ch_" + id, payment_intent: pi };
  await run(
    applyStripeEvent(
      env,
      await event("charge.refunded", { ...charge, amount_refunded: 250 }),
    ),
  );
  expect(
    (await run(app.execute("getCreditAccount", { tenantId: id }, actor)))
      .balance,
  ).toBe(75);
  const half = await event("charge.refunded", { ...charge, amount_refunded: 500 });
  await Promise.all([
    run(applyStripeEvent(env, half)),
    run(applyStripeEvent(env, half)),
  ]);
  await run(
    applyStripeEvent(
      env,
      await event("charge.refunded", { ...charge, amount_refunded: 250 }),
    ),
  );
  expect(
    (await run(app.execute("getCreditAccount", { tenantId: id }, actor)))
      .balance,
  ).toBe(50);
  const reversals = await env.SHARD_0.prepare(
    "SELECT SUM(entitlement) AS amount FROM credit_reversals WHERE tenant_id = ?",
  )
    .bind(id)
    .first<{
      amount: number;
    }>();
  expect(reversals?.amount).toBe(50);
});
it("records a spent-credit refund debt and freezes further usage without negative balance", async () => {
  const { id, app, actor } = await fixture(),
    pi = "pi_" + id;
  await run(
    applyStripeEvent(
      env,
      await event("checkout.session.completed", {
        id: "cs_" + id,
        mode: "payment",
        payment_status: "paid",
        metadata: { kind: "credits", credits: "100" },
        client_reference_id: id,
        payment_intent: pi,
        amount_total: 1000,
      }),
    ),
  );
  await run(
    app.execute(
      "reserveCredits",
      { tenantId: id, id: "spent", amount: 80, operation: "test" },
      actor,
    ),
  );
  await run(
    app.execute(
      "commitCredits",
      { tenantId: id, id: "spent", amount: 80 },
      actor,
    ),
  );
  await run(
    applyStripeEvent(
      env,
      await event("charge.refunded", {
        id: "ch_" + id,
        payment_intent: pi,
        amount_refunded: 1000,
      }),
    ),
  );
  expect(
    await run(app.execute("getCreditAccount", { tenantId: id }, actor)),
  ).toMatchObject({ balance: 0, frozen: true });
  expect(
    await env.SHARD_0.prepare(
      "SELECT entitlement,debited FROM credit_reversals WHERE tenant_id = ?",
    )
      .bind(id)
      .first(),
  ).toMatchObject({ entitlement: 100, debited: 20 });
});
it("reconciles synchronous recharge and duplicate webhook delivery without a stuck pending payment", async () => {
  const { id, app, actor } = await fixture();
  await run(app.execute("getRecharge", { tenantId: id }, actor));
  const intent = {
    id: "pi_" + id,
    status: "succeeded",
    amount_received: 1000,
    metadata: { kind: "recharge", tenantId: id, credits: "100" },
  } satisfies Pick<
    Stripe.PaymentIntent,
    "id" | "status" | "amount_received" | "metadata"
  >;
  await run(recordRecharge(env, intent));
  await run(applyStripeEvent(env, await event("payment_intent.succeeded", intent)));
  expect(
    (await run(app.execute("getCreditAccount", { tenantId: id }, actor)))
      .balance,
  ).toBe(100);
  expect(
    await run(app.execute("getRecharge", { tenantId: id }, actor)),
  ).toMatchObject({ status: "idle", pendingPaymentIntentId: null });
});
it("retains resolved dispute states after late creation and keeps lost disputes frozen", async () => {
  const { id, app, actor } = await fixture(),
    pi = "pi_" + id;
  await run(
    applyStripeEvent(
      env,
      await event("checkout.session.completed", {
        id: "cs_" + id,
        mode: "payment",
        payment_status: "paid",
        metadata: { kind: "credits", credits: "100" },
        client_reference_id: id,
        payment_intent: pi,
        amount_total: 1000,
      }),
    ),
  );
  const dispute = {
    id: "dp_" + id,
    payment_intent: pi,
    status: "needs_response",
  };
  await run(applyStripeEvent(env, await event("charge.dispute.created", dispute)));
  expect(
    (await run(app.execute("getCreditAccount", { tenantId: id }, actor)))
      .frozen,
  ).toBe(true);
  await run(
    applyStripeEvent(
      env,
      await event("charge.dispute.closed", { ...dispute, status: "won" }),
    ),
  );
  await run(applyStripeEvent(env, await event("charge.dispute.created", dispute)));
  expect(
    await env.CONTROL_DB.prepare(
      "SELECT status FROM billing_disputes WHERE id = ?",
    )
      .bind(dispute.id)
      .first(),
  ).toMatchObject({ status: "won" });
  expect(
    (await run(app.execute("getCreditAccount", { tenantId: id }, actor)))
      .frozen,
  ).toBe(false);
  const lost = { ...dispute, id: "lost_" + id, status: "lost" };
  await run(applyStripeEvent(env, await event("charge.dispute.closed", lost)));
  await run(
    applyStripeEvent(
      env,
      await event("charge.dispute.created", { ...lost, status: "needs_response" }),
    ),
  );
  expect(
    (await run(app.execute("getCreditAccount", { tenantId: id }, actor)))
      .frozen,
  ).toBe(true);
});

it("persists 3DS recovery when an injected payment provider fails in the typed channel", async () => {
  const { id } = await fixture();
  const { Layer, Effect } = await import("effect");
  const { StripePayments } = await import("@tx-agent-kit/billing");
  const { DomainError } = await import("@tx-agent-kit/runtime");
  const { sweepRecharge } = await import("./billing-events");
  const pending = {
    id: "pi_" + id,
    object: "payment_intent",
    status: "requires_action",
    client_secret: "fixture-client-secret",
    amount: 1000,
    amount_capturable: 0,
    amount_received: 0,
    metadata: {},
    currency: "gbp",
    created: 100,
    allowed_payment_method_types: null,
    application: null,
    application_fee_amount: null,
    automatic_payment_methods: null,
    canceled_at: null,
    cancellation_reason: null,
    capture_method: "automatic",
    confirmation_method: "automatic",
    customer: null,
    customer_account: null,
    description: null,
    excluded_payment_method_types: null,
    last_payment_error: null,
    latest_charge: null,
    livemode: false,
    managed_payments: { enabled: false },
    next_action: null,
    on_behalf_of: null,
    payment_method: null,
    payment_method_configuration_details: null,
    payment_method_options: {},
    payment_method_types: ["card"],
    processing: null,
    receipt_email: null,
    review: null,
    setup_future_usage: null,
    shipping: null,
    source: null,
    statement_descriptor: null,
    statement_descriptor_suffix: null,
    transfer_group: null,
  } satisfies Stripe.PaymentIntent;
  const payments = Layer.succeed(StripePayments, {
    price: () =>
      Effect.succeed({
        active: true,
        unit_amount: 100,
        recurring: null,
        currency: "gbp",
      }),
    customer: () =>
      Effect.succeed({
        id: "cus_" + id,
        invoice_settings: { default_payment_method: "pm_fixture" },
      }),
    intent: () => Effect.succeed(pending),
    charge: () =>
      Effect.fail(
        new DomainError({
          code: "unavailable",
          message: "Additional authentication required",
          cause: { payment_intent: pending },
        }),
      ),
    createCustomer: () =>
      Effect.succeed({
        id: "cus_" + id,
        invoice_settings: { default_payment_method: "pm_fixture" },
      }),
    createPortalSession: () =>
      Effect.succeed({
        url: "https://billing.stripe.test/portal",
      }),
    createCheckoutSession: () =>
      Effect.succeed({
        url: "https://checkout.stripe.test/session",
      }),
    listInvoices: () => Effect.succeed([]),
  });
  await env.CONTROL_DB.prepare(
    "INSERT INTO subscriptions (tenant_id,stripe_customer_id,updated_at) VALUES (?,?,0)",
  )
    .bind(id, "cus_" + id)
    .run();
  await env.CONTROL_DB.prepare(
    "INSERT INTO billing_preferences (tenant_id,enabled,threshold,monthly_limit_cents) VALUES (?,TRUE,10,1000)",
  )
    .bind(id)
    .run();
  const configured = {
    ...env,
    STRIPE_SECRET_KEY: "fixture",
    STRIPE_TOPUP_PRICE_ID: "price_fixture",
    STRIPE_TOPUP_CREDITS: "10",
    LOCAL_EXTERNAL_EFFECTS: "true",
  };
  await expect(
    run(
      sweepRecharge(
        env.SHARD_0,
        { ...configured, LOCAL_EXTERNAL_EFFECTS: "false" },
        payments,
      ),
    ),
  ).resolves.toEqual({ attempted: 0 });
  await expect(
    run(sweepRecharge(env.SHARD_0, configured, payments)),
  ).resolves.toEqual({ attempted: 1 });
  expect(
    await env.CONTROL_DB.prepare(
      "SELECT status,pending_payment_intent_id,client_secret FROM billing_preferences WHERE tenant_id = ?",
    )
      .bind(id)
      .first(),
  ).toMatchObject({
    status: "requires_action",
    pending_payment_intent_id: pending.id,
    client_secret: pending.client_secret,
  });
  await expect(
    run(sweepRecharge(env.SHARD_0, configured, payments)),
  ).resolves.toEqual({ attempted: 0 });
});

it("acknowledges subscription invoice refunds and non-credit disputes cleanly without retry storms", async () => {
  const { id } = await fixture();
  const refundEvent = await event("charge.refunded", {
    id: "ch_sub_" + id,
    payment_intent: "pi_sub_" + id,
    invoice: "in_sub_" + id,
    amount_refunded: 2900,
    metadata: {},
  });
  await expect(run(applyStripeEvent(env, refundEvent))).resolves.toBeUndefined();
  expect(
    await env.CONTROL_DB.prepare(
      "SELECT id FROM billing_webhook_events WHERE id = ?",
    )
      .bind(refundEvent.id)
      .first(),
  ).toMatchObject({ id: refundEvent.id });

  const disputeEvent = await event("charge.dispute.created", {
    id: "dp_sub_" + id,
    payment_intent: "pi_sub_" + id,
    status: "needs_response",
    metadata: { kind: "subscription" },
  });
  await expect(
    run(applyStripeEvent(env, disputeEvent)),
  ).resolves.toBeUndefined();

  // Out-of-order credit refund (no invoice, non-excluded metadata) must still reject so Stripe retries.
  await expect(
    run(
      applyStripeEvent(
        env,
        await event("charge.refunded", {
          id: "ch_early_" + id,
          payment_intent: "pi_missing_" + id,
          amount_refunded: 500,
          metadata: {},
        }),
      ),
    ),
  ).rejects.toMatchObject({ code: "invalid" });
});

it("avoids cross-shard polling, prevents processing double-claims, and unwedges canceled pending intents", async () => {
  const { id } = await fixture();
  const { Layer, Effect } = await import("effect");
  const { Billing, StripePayments } = await import("@tx-agent-kit/billing");
  const { vi } = await import("vitest");
  const { sweepRecharge } = await import("./billing-events");
  const { inControl } = await import("./context");
  const { billingLayer } = await import("./layers");

  const canceledIntent: BillingPaymentIntent = {
    id: "pi_canceled_" + id,
    status: "canceled",
    client_secret: null,
    amount_received: 0,
    metadata: {},
  };

  const intentSpy = vi.fn(() => Effect.succeed(canceledIntent));
  const payments = Layer.succeed(StripePayments, {
    price: () =>
      Effect.succeed({
        active: true,
        unit_amount: 100,
        recurring: null,
        currency: "gbp",
      }),
    customer: () => Effect.die("unused"),
    intent: intentSpy,
    charge: () => Effect.die("unused"),
    createCustomer: () => Effect.die("unused"),
    createPortalSession: () => Effect.die("unused"),
    createCheckoutSession: () => Effect.die("unused"),
    listInvoices: () => Effect.succeed([]),
  });

  await env.CONTROL_DB.prepare(
    "INSERT INTO subscriptions (tenant_id,stripe_customer_id,updated_at) VALUES (?,?,0)",
  )
    .bind(id, "cus_sweep_" + id)
    .run();
  await env.CONTROL_DB.prepare(
    "INSERT INTO billing_preferences (tenant_id,enabled,threshold,monthly_limit_cents,status,pending_payment_intent_id,client_secret) VALUES (?,TRUE,10,1000,'requires_action',?,'secret_old')",
  )
    .bind(id, canceledIntent.id)
    .run();

  const configured = {
    ...env,
    STRIPE_SECRET_KEY: "fixture",
    STRIPE_TOPUP_PRICE_ID: "price_fixture",
    STRIPE_TOPUP_CREDITS: "10",
    LOCAL_EXTERNAL_EFFECTS: "true",
  };

  // Tenant resides on SHARD_0: sweeping SHARD_1 must NEVER poll Stripe for this tenant.
  await run(sweepRecharge(env.SHARD_1, configured, payments));
  expect(intentSpy).not.toHaveBeenCalled();

  // Sweeping SHARD_0 reconciles the canceled pending PaymentIntent and unwedges to idle.
  await run(sweepRecharge(env.SHARD_0, configured, payments));
  expect(intentSpy).toHaveBeenCalledWith(canceledIntent.id);
  expect(
    await env.CONTROL_DB.prepare(
      "SELECT status, pending_payment_intent_id, client_secret FROM billing_preferences WHERE tenant_id = ?",
    )
      .bind(id)
      .first(),
  ).toMatchObject({
    status: "idle",
    pending_payment_intent_id: null,
    client_secret: null,
  });

  // Concurrent claimRechargeAttempt: only ONE caller wins, and a still-processing row cannot be reclaimed inside the lease window.
  const now = Date.now();
  const cycleStart = Math.floor(now / 900000) * 900000;
  const [claimA, claimB] = await Promise.all([
    run(
      inControl(
        env,
        Billing.use((s) => s.claimRechargeAttempt(id, now, cycleStart)),
        billingLayer(env),
      ),
    ),
    run(
      inControl(
        env,
        Billing.use((s) => s.claimRechargeAttempt(id, now, cycleStart)),
        billingLayer(env),
      ),
    ),
  ]);
  expect([claimA, claimB].filter(Boolean)).toHaveLength(1);
  // Even if next cycle starts 1 minute later, status='processing' inside 15-minute lease blocks reclaiming!
  const reclaimInsideLease = await run(
    inControl(
      env,
      Billing.use((s) =>
        s.claimRechargeAttempt(id, now + 60_000, now + 60_000),
      ),
      billingLayer(env),
    ),
  );
  expect(reclaimInsideLease).toBe(false);
});

it("enforces cross-cycle sliding cooldown, post-claim re-check, card-decline recovery, placement check, and per-tenant isolation", async () => {
  const { Layer, Effect } = await import("effect");
  const { Billing, StripePayments } = await import("@tx-agent-kit/billing");
  const { Credits } = await import("@tx-agent-kit/credits");
  const { connect, DomainError } = await import("@tx-agent-kit/runtime");
  const { vi } = await import("vitest");
  const { sweepRecharge } = await import("./billing-events");
  const { inControl, inTenant } = await import("./context");
  const { billingLayer } = await import("./layers");

  const configured = {
    ...env,
    STRIPE_SECRET_KEY: "fixture",
    STRIPE_TOPUP_PRICE_ID: "price_fixture",
    STRIPE_TOPUP_CREDITS: "10",
    LOCAL_EXTERNAL_EFFECTS: "true",
  };

  // 1. Cross-cycle sliding cooldown: two claims 700ms apart across a 15-minute cycle boundary must NOT both win.
  const cooldownTenant = await fixture();
  await env.CONTROL_DB.prepare(
    "INSERT INTO billing_preferences (tenant_id,enabled,threshold,monthly_limit_cents) VALUES (?,TRUE,10,1000)",
  )
    .bind(cooldownTenant.id)
    .run();

  const boundary = 900_000 * 2_000_000;
  const firstClaim = await run(
    inControl(
      configured,
      Billing.use((s) =>
        s.claimRechargeAttempt(
          cooldownTenant.id,
          boundary - 100,
          boundary - 900_000,
        ),
      ),
      billingLayer(configured),
    ),
  );
  expect(firstClaim).toBe(true);
  // Reset back to idle as if the first recharge succeeded synchronously.
  await run(
    inControl(
      configured,
      Billing.use((s) => s.resetRechargeIdle(cooldownTenant.id)),
      billingLayer(configured),
    ),
  );
  // 700ms later (inside the NEXT 15-minute cycle): sliding 15-minute cooldown MUST reject!
  const crossBoundaryClaim = await run(
    inControl(
      configured,
      Billing.use((s) =>
        s.claimRechargeAttempt(cooldownTenant.id, boundary + 600, boundary),
      ),
      billingLayer(configured),
    ),
  );
  expect(crossBoundaryClaim).toBe(false);
  // After the full 15-minute sliding window elapses, claiming succeeds again.
  const afterCooldownClaim = await run(
    inControl(
      configured,
      Billing.use((s) =>
        s.claimRechargeAttempt(
          cooldownTenant.id,
          boundary - 100 + 15 * 60_000 + 1,
          boundary + 900_000,
        ),
      ),
      billingLayer(configured),
    ),
  );
  expect(afterCooldownClaim).toBe(true);
  await env.CONTROL_DB.prepare(
    "UPDATE billing_preferences SET enabled = FALSE WHERE tenant_id = ?",
  )
    .bind(cooldownTenant.id)
    .run();

  // 2. Card-decline sets status='failed' with pending_payment_intent_id=NULL so updateRecharge cleanly recovers to 'idle'.
  const declinedTenant = await fixture();
  await env.CONTROL_DB.prepare(
    "INSERT INTO subscriptions (tenant_id,stripe_customer_id,updated_at) VALUES (?,?,0)",
  )
    .bind(declinedTenant.id, "cus_decline_" + declinedTenant.id)
    .run();
  await env.CONTROL_DB.prepare(
    "INSERT INTO billing_preferences (tenant_id,enabled,threshold,monthly_limit_cents) VALUES (?,TRUE,10,1000)",
  )
    .bind(declinedTenant.id)
    .run();
  const declinePayments = Layer.succeed(StripePayments, {
    price: () =>
      Effect.succeed({
        active: true,
        unit_amount: 100,
        recurring: null,
        currency: "gbp",
      }),
    customer: () =>
      Effect.succeed({
        id: "cus_decline_" + declinedTenant.id,
        invoice_settings: { default_payment_method: "pm_declined" },
      }),
    intent: () => Effect.die("unused"),
    charge: () =>
      Effect.fail(
        new DomainError({
          code: "unavailable",
          message: "Your card was declined",
          cause: {
            payment_intent: {
              id: "pi_declined_" + declinedTenant.id,
              status: "requires_payment_method",
              client_secret: "secret_declined",
            },
          },
        }),
      ),
    createCustomer: () => Effect.die("unused"),
    createPortalSession: () => Effect.die("unused"),
    createCheckoutSession: () => Effect.die("unused"),
    listInvoices: () => Effect.succeed([]),
  });
  // Passing wrong databaseId skips the tenant via Tenancy placement verification.
  await expect(
    run(sweepRecharge(env.SHARD_0, configured, declinePayments, "shard-1")),
  ).resolves.toEqual({ attempted: 0 });
  // Sweeping the tenant's actual shard handles the decline without wedging pending_payment_intent_id.
  await expect(
    run(sweepRecharge(env.SHARD_0, configured, declinePayments, "shard-0")),
  ).resolves.toEqual({ attempted: 1 });
  expect(
    await env.CONTROL_DB.prepare(
      "SELECT status, pending_payment_intent_id, client_secret FROM billing_preferences WHERE tenant_id = ?",
    )
      .bind(declinedTenant.id)
      .first(),
  ).toMatchObject({
    status: "failed",
    pending_payment_intent_id: null,
    client_secret: null,
  });
  await run(
    inControl(
      configured,
      Billing.use((s) =>
        s.updateRecharge(declinedTenant.id, {
          enabled: false,
          threshold: 10,
          monthlyLimitCents: 1000,
        }),
      ),
      billingLayer(configured),
    ),
  );
  expect(
    await env.CONTROL_DB.prepare(
      "SELECT status FROM billing_preferences WHERE tenant_id = ?",
    )
      .bind(declinedTenant.id)
      .first(),
  ).toMatchObject({ status: "idle" });

  // 3. Post-claim re-check: if credits are topped up after claimRechargeAttempt wins, sweep resets to idle and skips Stripe charge.
  const recheckTenant = await fixture();
  await env.CONTROL_DB.prepare(
    "INSERT INTO subscriptions (tenant_id,stripe_customer_id,updated_at) VALUES (?,?,0)",
  )
    .bind(recheckTenant.id, "cus_recheck_" + recheckTenant.id)
    .run();
  await env.CONTROL_DB.prepare(
    "INSERT INTO billing_preferences (tenant_id,enabled,threshold,monthly_limit_cents) VALUES (?,TRUE,10,1000)",
  )
    .bind(recheckTenant.id)
    .run();
  const recheckChargeSpy = vi.fn(() => Effect.die("must not charge"));
  // Deterministically top up balance right after claimRechargeAttempt resolves so the post-claim re-check sees balance >= threshold.
  const controlClient = connect(env.CONTROL_DB);
  const origUpdate = controlClient.update.bind(controlClient);
  let injectedGrant = false;
  const updateSpy = vi
    .spyOn(controlClient, "update")
    .mockImplementation((table) => {
      const builder = origUpdate(table);
      const set = builder.set.bind(builder);
      return Object.assign(builder, {
        set: (values: Parameters<typeof set>[0]) => {
          const setBuilder = set(values);
          const where = setBuilder.where.bind(setBuilder);
          return Object.assign(setBuilder, {
            where: (condition: Parameters<typeof where>[0]) => {
              const whereBuilder = where(condition);
              const returning = whereBuilder.returning.bind(whereBuilder);
              return Object.assign(whereBuilder, {
                returning: (fields: Parameters<typeof returning>[0]) =>
                  Promise.resolve(returning(fields)).then(async (rows) => {
                    if (!injectedGrant && Array.isArray(rows) && rows.length > 0) {
                      injectedGrant = true;
                      await run(
                        inTenant(
                          configured,
                          recheckTenant.id,
                          Credits.use((s) => s.grant("concurrent-topup", 50)),
                          Credits.Live,
                        ),
                      );
                    }
                    return rows;
                  }),
              });
            },
          });
        },
      });
    });
  const recheckPayments = Layer.succeed(StripePayments, {
    price: () =>
      Effect.succeed({
        active: true,
        unit_amount: 100,
        recurring: null,
        currency: "gbp",
      }),
    customer: () => Effect.die("must not fetch customer after re-check skip"),
    intent: () => Effect.die("unused"),
    charge: recheckChargeSpy,
    createCustomer: () => Effect.die("unused"),
    createPortalSession: () => Effect.die("unused"),
    createCheckoutSession: () => Effect.die("unused"),
    listInvoices: () => Effect.succeed([]),
  });
  try {
    await expect(
      run(sweepRecharge(env.SHARD_0, configured, recheckPayments, "shard-0")),
    ).resolves.toEqual({ attempted: 0 });
  } finally {
    updateSpy.mockRestore();
  }
  expect(injectedGrant).toBe(true);
  expect(recheckChargeSpy).not.toHaveBeenCalled();
  expect(
    await env.CONTROL_DB.prepare(
      "SELECT status FROM billing_preferences WHERE tenant_id = ?",
    )
      .bind(recheckTenant.id)
      .first(),
  ).toMatchObject({ status: "idle" });
  await env.CONTROL_DB.prepare(
    "UPDATE billing_preferences SET enabled = FALSE WHERE tenant_id = ?",
  )
    .bind(recheckTenant.id)
    .run();

  // 4. Per-tenant error isolation: a Stripe outage on Tenant A's pending intent must NOT abort Tenant B on the same shard.
  const brokenTenant = await fixture();
  const healthyTenant = await fixture();
  await env.CONTROL_DB.prepare(
    "INSERT INTO subscriptions (tenant_id,stripe_customer_id,updated_at) VALUES (?,?,0),(?,?,0)",
  )
    .bind(
      brokenTenant.id,
      "cus_broken_" + brokenTenant.id,
      healthyTenant.id,
      "cus_healthy_" + healthyTenant.id,
    )
    .run();
  await env.CONTROL_DB.prepare(
    "INSERT INTO billing_preferences (tenant_id,enabled,threshold,monthly_limit_cents,status,pending_payment_intent_id) VALUES (?,TRUE,10,1000,'requires_action',?)",
  )
    .bind(brokenTenant.id, "pi_broken_" + brokenTenant.id)
    .run();
  await env.CONTROL_DB.prepare(
    "INSERT INTO billing_preferences (tenant_id,enabled,threshold,monthly_limit_cents) VALUES (?,TRUE,10,1000)",
  )
    .bind(healthyTenant.id)
    .run();

  const isolationPayments = Layer.succeed(StripePayments, {
    price: () =>
      Effect.succeed({
        active: true,
        unit_amount: 100,
        recurring: null,
        currency: "gbp",
      }),
    customer: (customerId) =>
      Effect.succeed({
        id: customerId,
        invoice_settings: { default_payment_method: "pm_healthy" },
      }),
    intent: () =>
      Effect.fail(
        new DomainError({
          code: "unavailable",
          message: "Stripe transient outage for broken tenant",
        }),
      ),
    charge: (params) =>
      Effect.succeed({
        id: "pi_ok_" + healthyTenant.id,
        status: "succeeded",
        client_secret: null,
        amount_received: params.amount,
        // Stripe stores metadata values as strings and drops null keys.
        metadata: Object.fromEntries(
          Object.entries(params.metadata ?? {}).flatMap(([key, value]) =>
            value === null ? [] : [[key, String(value)]],
          ),
        ),
      }),
    createCustomer: () => Effect.die("unused"),
    createPortalSession: () => Effect.die("unused"),
    createCheckoutSession: () => Effect.die("unused"),
    listInvoices: () => Effect.succeed([]),
  });

  await expect(
    run(sweepRecharge(env.SHARD_0, configured, isolationPayments, "shard-0")),
  ).resolves.toEqual({ attempted: 1 });
  expect(
    (
      await run(
        healthyTenant.app.execute(
          "getCreditAccount",
          { tenantId: healthyTenant.id },
          healthyTenant.actor,
        ),
      )
    ).balance,
  ).toBe(10);
});

it("processes shard-1 tenants in sweepRecharge when shard-0 and shard-1 share one DatabaseBinding", async () => {
  const { Layer, Effect } = await import("effect");
  const { StripePayments } = await import("@tx-agent-kit/billing");
  const { sweepRecharge } = await import("./billing-events");

  const sharedEnv = {
    ...env,
    SHARD_1: env.SHARD_0,
    DEFAULT_SHARD: "shard-1",
    STRIPE_SECRET_KEY: "fixture",
    STRIPE_TOPUP_PRICE_ID: "price_fixture",
    STRIPE_TOPUP_CREDITS: "10",
    LOCAL_EXTERNAL_EFFECTS: "true",
  };

  const createShard1Tenant = async () => {
    const app = createApplication(sharedEnv);
    const login = await app.auth.api.signUpEmail({
      body: {
        email: crypto.randomUUID() + "@example.test",
        name: "Shard1 Billing",
        password: "billing-test-password-123",
      },
    });
    const actor = {
      userId: login.user.id,
      headers: new Headers({ authorization: "Bearer " + login.token }),
    };
    const org = await run(
      app.execute(
        "createOrganization",
        { name: "Shard1 Org", slug: crypto.randomUUID() },
        actor,
      ),
    );
    await env.CONTROL_DB.prepare(
      "INSERT INTO subscriptions (tenant_id,stripe_customer_id,updated_at) VALUES (?,?,0)",
    )
      .bind(org.id, "cus_s1_" + org.id)
      .run();
    await env.CONTROL_DB.prepare(
      "INSERT INTO billing_preferences (tenant_id,enabled,threshold,monthly_limit_cents) VALUES (?,TRUE,10,1000)",
    )
      .bind(org.id)
      .run();
    return { app, actor, id: org.id };
  };

  const makePayments = () =>
    Layer.succeed(StripePayments, {
      price: () =>
        Effect.succeed({
          active: true,
          unit_amount: 100,
          recurring: null,
          currency: "gbp",
        }),
      customer: (customerId) =>
        Effect.succeed({
          id: customerId,
          invoice_settings: { default_payment_method: "pm_shared" },
        }),
      intent: (id) =>
        Effect.succeed({
          id,
          status: "requires_action",
          amount_received: 0,
          metadata: {},
          client_secret: null,
        }),
      charge: (params) =>
        Effect.succeed({
          id: "pi_shared_" + (params.metadata?.tenantId ?? crypto.randomUUID()),
          status: "succeeded",
          amount_received: params.amount,
          metadata: receivedMetadata(params),
          client_secret: null,
        }),
      createCustomer: () => Effect.die("unused"),
      createPortalSession: () => Effect.die("unused"),
      createCheckoutSession: () => Effect.die("unused"),
      listInvoices: () => Effect.succeed([]),
    });

  // 1. Omitted databaseId sweeps all tenants backed by the shared DatabaseBinding (including shard-1).
  const tenantDefault = await createShard1Tenant();
  await expect(
    run(sweepRecharge(sharedEnv.SHARD_0, sharedEnv, makePayments())),
  ).resolves.toEqual({ attempted: 1 });
  expect(
    (
      await run(
        tenantDefault.app.execute(
          "getCreditAccount",
          { tenantId: tenantDefault.id },
          tenantDefault.actor,
        ),
      )
    ).balance,
  ).toBe(10);

  // 2. Single deduplicated shard alias ("shard-0") expands to all aliases sharing the same physical binding.
  const tenantAlias = await createShard1Tenant();
  await expect(
    run(sweepRecharge(sharedEnv.SHARD_0, sharedEnv, makePayments(), "shard-0")),
  ).resolves.toEqual({ attempted: 1 });
  expect(
    (
      await run(
        tenantAlias.app.execute(
          "getCreditAccount",
          { tenantId: tenantAlias.id },
          tenantAlias.actor,
        ),
      )
    ).balance,
  ).toBe(10);

  // 3. Explicit array of shard IDs ["shard-0", "shard-1"] processes shard-1 tenants.
  const tenantArray = await createShard1Tenant();
  await expect(
    run(
      sweepRecharge(sharedEnv.SHARD_0, sharedEnv, makePayments(), [
        "shard-0",
        "shard-1",
      ]),
    ),
  ).resolves.toEqual({ attempted: 1 });
  expect(
    (
      await run(
        tenantArray.app.execute(
          "getCreditAccount",
          { tenantId: tenantArray.id },
          tenantArray.actor,
        ),
      )
    ).balance,
  ).toBe(10);

  // 4. Explicit single-shard allowlist ["shard-0"] skips shard-1 tenants.
  const tenantExcluded = await createShard1Tenant();
  await expect(
    run(
      sweepRecharge(sharedEnv.SHARD_0, sharedEnv, makePayments(), ["shard-0"]),
    ),
  ).resolves.toEqual({ attempted: 0 });
  expect(
    (
      await run(
        tenantExcluded.app.execute(
          "getCreditAccount",
          { tenantId: tenantExcluded.id },
          tenantExcluded.actor,
        ),
      )
    ).balance,
  ).toBe(0);
  await env.CONTROL_DB.prepare(
    "UPDATE billing_preferences SET enabled = FALSE WHERE tenant_id = ?",
  )
    .bind(tenantExcluded.id)
    .run();
});

it("processes shard-1 tenants when SHARD_0 and SHARD_1 are distinct DatabaseBinding instances and allowedDatabaseIds includes both", async () => {
  const { Layer, Effect } = await import("effect");
  const { StripePayments } = await import("@tx-agent-kit/billing");
  const { DatabaseBinding } = await import("@tx-agent-kit/runtime");
  const { sweepRecharge } = await import("./billing-events");

  // Two distinct DatabaseBinding instances referencing the same underlying Postgres pool (e.g., deduplicated by normalized URL).
  const distinctShard1 = new DatabaseBinding(env.SHARD_0.pool);
  expect(distinctShard1).not.toBe(env.SHARD_0);

  const distinctEnv = {
    ...env,
    SHARD_1: distinctShard1,
    DEFAULT_SHARD: "shard-1",
    STRIPE_SECRET_KEY: "fixture",
    STRIPE_TOPUP_PRICE_ID: "price_fixture",
    STRIPE_TOPUP_CREDITS: "10",
    LOCAL_EXTERNAL_EFFECTS: "true",
  };

  const app = createApplication(distinctEnv);
  const login = await app.auth.api.signUpEmail({
    body: {
      email: crypto.randomUUID() + "@example.test",
      name: "Distinct Shard1",
      password: "billing-test-password-123",
    },
  });
  const actor = {
    userId: login.user.id,
    headers: new Headers({ authorization: "Bearer " + login.token }),
  };
  const org = await run(
    app.execute(
      "createOrganization",
      { name: "Distinct Shard1 Org", slug: crypto.randomUUID() },
      actor,
    ),
  );
  await env.CONTROL_DB.prepare(
    "INSERT INTO subscriptions (tenant_id,stripe_customer_id,updated_at) VALUES (?,?,0)",
  )
    .bind(org.id, "cus_distinct_" + org.id)
    .run();
  await env.CONTROL_DB.prepare(
    "INSERT INTO billing_preferences (tenant_id,enabled,threshold,monthly_limit_cents) VALUES (?,TRUE,10,1000)",
  )
    .bind(org.id)
    .run();

  const payments = Layer.succeed(StripePayments, {
    price: () =>
      Effect.succeed({
        active: true,
        unit_amount: 100,
        recurring: null,
        currency: "gbp",
      }),
    customer: (customerId) =>
      Effect.succeed({
        id: customerId,
        invoice_settings: { default_payment_method: "pm_distinct" },
      }),
    intent: (id) =>
      Effect.succeed({
        id,
        status: "requires_action",
        amount_received: 0,
        metadata: {},
        client_secret: null,
      }),
    charge: (params) =>
      Effect.succeed({
        id: "pi_distinct_" + org.id,
        status: "succeeded",
        amount_received: params.amount,
        metadata: receivedMetadata(params),
        client_secret: null,
      }),
    createCustomer: () => Effect.die("unused"),
    createPortalSession: () => Effect.die("unused"),
    createCheckoutSession: () => Effect.die("unused"),
    listInvoices: () => Effect.succeed([]),
  });

  await expect(
    run(
      sweepRecharge(distinctEnv.SHARD_0, distinctEnv, payments, [
        "shard-0",
        "shard-1",
      ]),
    ),
  ).resolves.toEqual({ attempted: 1 });
  expect(
    (
      await run(
        app.execute("getCreditAccount", { tenantId: org.id }, actor),
      )
    ).balance,
  ).toBe(10);
});

it("does not emit billing.payment_failed or flip preferences to failed on transient stripe.customer or post-charge DB errors", async () => {
  const { Layer, Effect } = await import("effect");
  const { StripePayments } = await import("@tx-agent-kit/billing");
  const { DomainError } = await import("@tx-agent-kit/runtime");
  const { vi } = await import("vitest");
  const { sweepRecharge } = await import("./billing-events");

  const configured = {
    ...env,
    STRIPE_SECRET_KEY: "fixture",
    STRIPE_TOPUP_PRICE_ID: "price_fixture",
    STRIPE_TOPUP_CREDITS: "10",
    LOCAL_EXTERNAL_EFFECTS: "true",
  };

  // 1. Transient stripe.customer failure must NOT flip status='failed' or emit billing.payment_failed.
  const customerFailTenant = await fixture();
  await env.CONTROL_DB.prepare(
    "INSERT INTO subscriptions (tenant_id,stripe_customer_id,updated_at) VALUES (?,?,0)",
  )
    .bind(customerFailTenant.id, "cus_transient_" + customerFailTenant.id)
    .run();
  await env.CONTROL_DB.prepare(
    "INSERT INTO billing_preferences (tenant_id,enabled,threshold,monthly_limit_cents) VALUES (?,TRUE,10,1000)",
  )
    .bind(customerFailTenant.id)
    .run();

  const customerFailPayments = Layer.succeed(StripePayments, {
    price: () =>
      Effect.succeed({
        active: true,
        unit_amount: 100,
        recurring: null,
        currency: "gbp",
      }),
    customer: () =>
      Effect.fail(
        new DomainError({
          code: "unavailable",
          message: "Stripe API transient 503",
        }),
      ),
    intent: (id) =>
      Effect.succeed({
        id,
        status: "requires_action",
        amount_received: 0,
        metadata: {},
        client_secret: null,
      }),
    charge: () => Effect.die("must not charge when customer lookup fails"),
    createCustomer: () => Effect.die("unused"),
    createPortalSession: () => Effect.die("unused"),
    createCheckoutSession: () => Effect.die("unused"),
    listInvoices: () => Effect.succeed([]),
  });

  await expect(
    run(
      sweepRecharge(
        env.SHARD_0,
        configured,
        customerFailPayments,
        "shard-0",
      ),
    ),
  ).resolves.toEqual({ attempted: 0 });
  expect(
    await env.CONTROL_DB.prepare(
      "SELECT status FROM billing_preferences WHERE tenant_id = ?",
    )
      .bind(customerFailTenant.id)
      .first<{ status: string }>(),
  ).toEqual({ status: "idle" });
  expect(
    await env.SHARD_0.prepare(
      "SELECT id FROM domain_events WHERE tenant_id = ? AND type = 'billing.payment_failed'",
    )
      .bind(customerFailTenant.id)
      .all(),
  ).toMatchObject({ results: [] });

  await env.CONTROL_DB.prepare(
    "UPDATE billing_preferences SET enabled = FALSE WHERE tenant_id = ?",
  )
    .bind(customerFailTenant.id)
    .run();

  // 2. Post-charge DB error inside recordRecharge must NOT flip status='failed' or emit billing.payment_failed.
  const dbFailTenant = await fixture();
  await env.CONTROL_DB.prepare(
    "INSERT INTO subscriptions (tenant_id,stripe_customer_id,updated_at) VALUES (?,?,0)",
  )
    .bind(dbFailTenant.id, "cus_dbfail_" + dbFailTenant.id)
    .run();
  await env.CONTROL_DB.prepare(
    "INSERT INTO billing_preferences (tenant_id,enabled,threshold,monthly_limit_cents) VALUES (?,TRUE,10,1000)",
  )
    .bind(dbFailTenant.id)
    .run();

  let batchSpy: ReturnType<typeof vi.spyOn> | undefined;
  const postChargeDbFailPayments = Layer.succeed(StripePayments, {
    price: () =>
      Effect.succeed({
        active: true,
        unit_amount: 100,
        recurring: null,
        currency: "gbp",
      }),
    customer: (customerId) =>
      Effect.succeed({
        id: customerId,
        invoice_settings: { default_payment_method: "pm_post_db_fail" },
      }),
    intent: (id) =>
      Effect.succeed({
        id,
        status: "requires_action",
        amount_received: 0,
        metadata: {},
        client_secret: null,
      }),
    charge: (params) => {
      batchSpy = vi
        .spyOn(env.SHARD_0.client, "batch")
        .mockRejectedValueOnce(new Error("transient shard DB error"));
      return Effect.succeed({
        id: "pi_post_dbfail_" + dbFailTenant.id,
        status: "succeeded",
        amount_received: params.amount,
        metadata: receivedMetadata(params),
        client_secret: null,
      });
    },
    createCustomer: () => Effect.die("unused"),
    createPortalSession: () => Effect.die("unused"),
    createCheckoutSession: () => Effect.die("unused"),
    listInvoices: () => Effect.succeed([]),
  });

  try {
    await expect(
      run(
        sweepRecharge(
          env.SHARD_0,
          configured,
          postChargeDbFailPayments,
          "shard-0",
        ),
      ),
    ).resolves.toEqual({ attempted: 0 });
  } finally {
    batchSpy?.mockRestore();
  }

  expect(
    await env.CONTROL_DB.prepare(
      "SELECT status FROM billing_preferences WHERE tenant_id = ?",
    )
      .bind(dbFailTenant.id)
      .first<{ status: string }>(),
  ).toEqual({ status: "processing" });
  expect(
    await env.SHARD_0.prepare(
      "SELECT id FROM domain_events WHERE tenant_id = ? AND type = 'billing.payment_failed'",
    )
      .bind(dbFailTenant.id)
      .all(),
  ).toMatchObject({ results: [] });

  await env.CONTROL_DB.prepare(
    "UPDATE billing_preferences SET enabled = FALSE WHERE tenant_id = ?",
  )
    .bind(dbFailTenant.id)
    .run();
});
