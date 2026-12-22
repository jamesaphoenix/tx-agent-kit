import type { BillingPaymentIntent } from "@domains/billing";
import { stripePaymentsTest } from "@domains/billing/testing";
import { failure, run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { createApplication } from "../application";
import { stripeEvent } from "../testing";
import { applyStripeEvent, sweepRecharge } from "./billing-events";

const configured = {
  ...env,
  STRIPE_SECRET_KEY: "fixture",
  STRIPE_TOPUP_PRICE_ID: "price_fixture",
  STRIPE_TOPUP_CREDITS: "10",
  LOCAL_EXTERNAL_EFFECTS: "true",
};

/** The only organization with automatic top-up on: below its threshold, with a saved card. */
const fixture = async () => {
  // A sweep covers every organization, so switch off the ones earlier tests left behind.
  await env.CONTROL_DB.prepare(
    "UPDATE billing_preferences SET enabled = FALSE",
  ).run();
  const app = createApplication(env);
  const login = await app.auth.api.signUpEmail({
    body: {
      email: `${crypto.randomUUID()}@example.test`,
      name: "Recharge",
      password: "recharge-test-password-123",
    },
  });
  const { id } = await run(
    app.execute(
      "createOrganization",
      { name: "Recharge", slug: crypto.randomUUID() },
      {
        userId: login.user.id,
        headers: new Headers({ authorization: `Bearer ${login.token}` }),
      },
    ),
  );
  await env.CONTROL_DB.prepare(
    "INSERT INTO subscriptions (tenant_id, stripe_customer_id, updated_at) VALUES (?, ?, 0)",
  )
    .bind(id, `cus_${id}`)
    .run();
  await env.CONTROL_DB.prepare(
    "INSERT INTO billing_preferences (tenant_id, enabled, threshold, monthly_limit_cents) VALUES (?, TRUE, 10, 1000)",
  )
    .bind(id)
    .run();
  return id;
};

/** What a charge does to the payment at Stripe, and whether the connection drops while it runs. */
interface Charge {
  readonly result: Partial<BillingPaymentIntent>;
  readonly drops?: boolean;
}
const paid: Charge = { result: { status: "succeeded", amount_received: 100 } };
const declined: Charge = { result: { status: "requires_payment_method" } };
const needsCustomer: Charge = { result: { status: "requires_action" } };
const answerLost: Charge = { ...paid, drops: true };
const requestLost: Charge = { result: {}, drops: true };

/** A Stripe that remembers its payments, so a test can count what the customer really paid. */
const fakeStripe = (charge: Charge) => {
  const payments = new Map<string, BillingPaymentIntent>();
  const stripe = { charge, online: true, whileCreating: async () => {} };
  const change = (id: string, next: Partial<BillingPaymentIntent>) =>
    Effect.suspend(() => {
      const payment = payments.get(id);
      if (!payment)
        return Effect.fail(failure("not_found", "No such payment_intent"));
      const changed = { ...payment, ...next };
      payments.set(id, changed);
      return stripe.online
        ? Effect.succeed(changed)
        : Effect.fail(failure("unavailable", "Request timed out"));
    });
  const layer = stripePaymentsTest({
    price: () =>
      Effect.succeed({
        active: true,
        unit_amount: 100,
        recurring: null,
        currency: "gbp",
      }),
    customer: (id) =>
      Effect.succeed({
        id,
        invoice_settings: { default_payment_method: "pm_default" },
      }),
    createIntent: (input) =>
      Effect.promise(async () => {
        await stripe.whileCreating();
        const payment: BillingPaymentIntent = {
          id: `pi_${crypto.randomUUID()}`,
          status: "requires_confirmation",
          client_secret: "secret_fixture",
          amount_received: 0,
          // Stripe stores metadata values as strings and drops null keys.
          metadata: Object.fromEntries(
            Object.entries(input.metadata ?? {}).flatMap(([key, value]) =>
              value === null ? [] : [[key, String(value)]],
            ),
          ),
        };
        payments.set(payment.id, payment);
        return payment;
      }),
    intent: (id) => change(id, {}),
    confirmIntent: (id) =>
      Effect.gen(function* () {
        if (stripe.charge.drops) stripe.online = false;
        const payment = yield* change(id, stripe.charge.result);
        // Stripe reports a card it could not charge as an error, not as a payment.
        if (payment.status !== "succeeded")
          return yield* failure("unavailable", "Your card was declined.");
        return payment;
      }),
    cancelIntent: (id) => change(id, { status: "canceled" }),
  });
  /** Every payment ever made, oldest first. */
  return Object.assign(stripe, { layer, payments: () => [...payments.values()] });
};

/** Sweep as if this many minutes had passed since the first one. */
const sweep = async (
  stripe: Pick<ReturnType<typeof fakeStripe>, "layer">,
  minutes = 0,
) => {
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.now() + minutes * 60_000);
  try {
    await run(sweepRecharge(env.SHARD_0, configured, stripe.layer, "shard-0"));
  } finally {
    clock.mockRestore();
  }
};

/** Send Stripe's webhook about a payment. */
const deliver = (
  stripe: Pick<ReturnType<typeof fakeStripe>, "layer">,
  type: "payment_intent.succeeded" | "payment_intent.payment_failed",
  payment: BillingPaymentIntent | undefined,
) =>
  run(
    Effect.flatMap(stripeEvent(type, { ...payment }, 100), (event) =>
      applyStripeEvent(env, event, stripe.layer),
    ),
  );

const preference = (tenantId: string) =>
  env.CONTROL_DB.prepare(
    "SELECT status, pending_payment_intent_id, client_secret FROM billing_preferences WHERE tenant_id = ?",
  )
    .bind(tenantId)
    .first<{
      status: string;
      pending_payment_intent_id: string | null;
      client_secret: string | null;
    }>();

const settled = (status: string) => ({
  status,
  pending_payment_intent_id: null,
  client_secret: null,
});

const balance = async (tenantId: string) =>
  (
    await env.SHARD_0.prepare(
      "SELECT balance FROM credit_accounts WHERE tenant_id = ?",
    )
      .bind(tenantId)
      .first<{ balance: number }>()
  )?.balance;

/** Notices about a problem, as opposed to the credits arriving. */
const notices = async (tenantId: string) =>
  (
    await env.SHARD_0.prepare(
      "SELECT type FROM domain_events WHERE tenant_id = ? AND type LIKE 'billing.%' AND type <> 'billing.credits_purchased'",
    )
      .bind(tenantId)
      .all<{ type: string }>()
  ).results.map((row) => row.type);

it("charges once when the payment went through but Stripe's answer got lost", async () => {
  const id = await fixture();
  const stripe = fakeStripe(answerLost);
  await sweep(stripe);
  // Nobody knows the outcome yet, so the payment stays on record and the customer hears nothing.
  expect(await preference(id)).toEqual({
    status: "processing",
    pending_payment_intent_id: stripe.payments()[0]?.id,
    client_secret: null,
  });
  expect(await balance(id)).toBe(0);

  stripe.online = true;
  await sweep(stripe, 16);
  await sweep(stripe, 32);
  expect(stripe.payments()).toMatchObject([{ status: "succeeded" }]);
  expect(await balance(id)).toBe(10);
  expect(await preference(id)).toEqual(settled("idle"));
  expect(await notices(id)).toEqual([]);
});

it("adds the credits as soon as the webhook reports the payment", async () => {
  const id = await fixture();
  const stripe = fakeStripe(answerLost);
  await sweep(stripe);
  const [payment] = stripe.payments();
  // This mark is how a later refund or dispute is recognised as one about credits.
  expect(payment?.metadata).toEqual({
    kind: "credits",
    tenantId: id,
    credits: "10",
  });
  await deliver(stripe, "payment_intent.succeeded", payment);
  expect(await balance(id)).toBe(10);
  expect(await preference(id)).toEqual(settled("idle"));

  stripe.online = true;
  await sweep(stripe, 16);
  expect(await balance(id)).toBe(10);
});

it("cancels a payment Stripe never got to charge, then starts again", async () => {
  const id = await fixture();
  const stripe = fakeStripe(requestLost);
  await sweep(stripe);

  Object.assign(stripe, { online: true, charge: paid });
  // A second sweep right away leaves it alone: the first one may still be charging.
  await sweep(stripe, 1);
  expect(stripe.payments()).toMatchObject([
    { status: "requires_confirmation" },
  ]);
  await sweep(stripe, 16);
  expect(await preference(id)).toEqual(settled("idle"));
  await sweep(stripe, 32);
  expect(stripe.payments()).toMatchObject([
    { status: "canceled" },
    { status: "succeeded" },
  ]);
  expect(await balance(id)).toBe(10);
});

it("does not charge when automatic top-up is turned off while the payment is being made", async () => {
  const id = await fixture();
  const stripe = fakeStripe(paid);
  stripe.whileCreating = async () => {
    await env.CONTROL_DB.prepare(
      "UPDATE billing_preferences SET enabled = FALSE WHERE tenant_id = ?",
    )
      .bind(id)
      .run();
  };
  await sweep(stripe);
  expect(stripe.payments()).toMatchObject([
    { status: "requires_confirmation" },
  ]);
  expect(await balance(id)).toBe(0);
});

it("stops after a declined card and tells the organization once", async () => {
  const id = await fixture();
  const stripe = fakeStripe(declined);
  await sweep(stripe);
  expect(await preference(id)).toEqual(settled("failed"));

  // Stripe reports the same decline to the webhook.
  const [payment] = stripe.payments();
  await deliver(stripe, "payment_intent.payment_failed", payment);
  await sweep(stripe, 16);
  expect(stripe.payments()).toHaveLength(1);
  expect(await notices(id)).toEqual(["billing.payment_failed"]);
});

it("tells the organization when a charge it was waiting for turns out declined", async () => {
  const id = await fixture();
  const stripe = fakeStripe({ ...declined, drops: true });
  await sweep(stripe);
  expect(await notices(id)).toEqual([]);

  const [payment] = stripe.payments();
  stripe.online = true;
  await deliver(stripe, "payment_intent.payment_failed", payment);
  await sweep(stripe, 16);
  expect(await preference(id)).toEqual(settled("failed"));
  expect(await notices(id)).toEqual(["billing.payment_failed"]);
});

it("keeps the payment so the customer can confirm it", async () => {
  const id = await fixture();
  const stripe = fakeStripe(needsCustomer);
  await sweep(stripe);
  await sweep(stripe, 16);
  const [payment] = stripe.payments();
  expect(await preference(id)).toEqual({
    status: "requires_action",
    pending_payment_intent_id: payment?.id,
    client_secret: "secret_fixture",
  });
  expect(stripe.payments()).toHaveLength(1);
  expect(await notices(id)).toEqual(["billing.recharge_requires_action"]);
});
