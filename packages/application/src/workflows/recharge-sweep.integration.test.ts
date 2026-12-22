import { Billing, type BillingPaymentIntent } from "@domains/billing";
import { stripePaymentsTest } from "@domains/billing/testing";
import { failure, run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { createApplication } from "../application";
import { inControl } from "../platform/context";
import { billingLayer } from "../platform/layers";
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

/** What a charge does to the payment at Stripe, and what we hear about it. */
interface Charge {
  readonly result: Partial<BillingPaymentIntent>;
  readonly drops?: boolean;
  readonly refused?: boolean;
}
const paid: Charge = { result: { status: "succeeded", amount_received: 100 } };
const declined: Charge = { result: { status: "requires_payment_method" } };
// What Stripe answers when the bank wants to see a customer who is not there.
const needsCustomer: Charge = {
  result: {
    status: "requires_payment_method",
    last_payment_error: { code: "authentication_required" },
  },
};
const answerLost: Charge = { ...paid, drops: true };
const requestLost: Charge = { result: {}, drops: true };
const refused: Charge = { result: {}, refused: true };

interface FakeStripe {
  charge: Charge;
  online: boolean;
  /** The card the customer picked in the billing portal. */
  defaultCard: string | null;
  /** The card Checkout saved. Checkout does not make it the default. */
  savedCard: string | undefined;
  deletedCustomer: boolean;
  whileCreating: () => Promise<void>;
}

/** A Stripe that remembers its payments, so a test can count what the customer really paid. */
const fakeStripe = (charge: Charge) => {
  const payments = new Map<string, BillingPaymentIntent>();
  const cards: Array<string | undefined> = [];
  const stripe: FakeStripe = {
    charge,
    online: true,
    defaultCard: "pm_default",
    savedCard: "pm_checkout",
    deletedCustomer: false,
    whileCreating: async () => {},
  };
  const answer = <A>(value: A) =>
    stripe.online
      ? Effect.succeed(value)
      : Effect.fail(failure("unavailable", "Request timed out"));
  const change = (id: string, next: Partial<BillingPaymentIntent>) =>
    Effect.suspend(() => {
      const payment = payments.get(id);
      if (!payment)
        return Effect.fail(failure("not_found", "No such payment_intent"));
      const changed = { ...payment, ...next };
      payments.set(id, changed);
      return answer(changed);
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
      answer(
        stripe.deletedCustomer
          ? { id, deleted: true }
          : {
              id,
              invoice_settings: { default_payment_method: stripe.defaultCard },
            },
      ),
    savedPaymentMethod: () => answer(stripe.savedCard),
    createIntent: (input) =>
      Effect.promise(async () => {
        await stripe.whileCreating();
        cards.push(input.payment_method);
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
        if (stripe.charge.refused)
          return yield* failure("invalid", "This card cannot be charged.");
        if (stripe.charge.drops) stripe.online = false;
        const payment = yield* change(id, stripe.charge.result);
        // Stripe reports a card it could not charge as an error, not as a payment.
        if (payment.status !== "succeeded")
          return yield* failure("unavailable", "Your card was declined.");
        return payment;
      }),
    cancelIntent: (id) => change(id, { status: "canceled" }),
  });
  return Object.assign(stripe, {
    layer,
    /** Every payment ever made, oldest first, and the card each one was made with. */
    payments: () => [...payments.values()],
    cards,
    /** The customer confirms the last payment in the browser, with this result. */
    customerConfirms: (result: Partial<BillingPaymentIntent>) =>
      run(change([...payments.keys()].at(-1) ?? "", result)),
  });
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

it("charges the card Checkout saved when the customer never picked a default", async () => {
  const id = await fixture();
  const stripe = fakeStripe(paid);
  stripe.defaultCard = null;
  await sweep(stripe);
  expect(stripe.cards).toEqual(["pm_checkout"]);
  expect(await balance(id)).toBe(10);
});

it("charges the default card when the customer picked one", async () => {
  await fixture();
  const stripe = fakeStripe(paid);
  await sweep(stripe);
  expect(stripe.cards).toEqual(["pm_default"]);
});

it.each([
  ["no card was saved", { defaultCard: null, savedCard: undefined }],
  ["the customer was deleted in Stripe", { deletedCustomer: true }],
])("stops and tells the organization once when %s", async (_reason, state) => {
  const id = await fixture();
  const stripe = Object.assign(fakeStripe(paid), state);
  for (const minutes of [0, 16, 32]) await sweep(stripe, minutes);
  expect(await preference(id)).toEqual(settled("failed"));
  expect(await notices(id)).toEqual(["billing.payment_failed"]);
  expect(stripe.payments()).toEqual([]);
});

it("stops and tells the organization once when it has never paid anything", async () => {
  const id = await fixture();
  await env.CONTROL_DB.prepare("DELETE FROM subscriptions WHERE tenant_id = ?")
    .bind(id)
    .run();
  const stripe = fakeStripe(paid);
  for (const minutes of [0, 16, 32]) await sweep(stripe, minutes);
  expect(await preference(id)).toEqual(settled("failed"));
  expect(await notices(id)).toEqual(["billing.payment_failed"]);
});

it("stops and tells the organization once when Stripe refuses to charge the card at all", async () => {
  const id = await fixture();
  const stripe = fakeStripe(refused);
  for (const minutes of [0, 16, 32]) await sweep(stripe, minutes);
  expect(stripe.payments()).toHaveLength(1);
  expect(await preference(id)).toEqual(settled("failed"));
  expect(await notices(id)).toEqual(["billing.payment_failed"]);
});

it("tries again on its own after a Stripe outage", async () => {
  const id = await fixture();
  const stripe = fakeStripe(paid);
  stripe.online = false;
  await sweep(stripe);
  expect(await preference(id)).toEqual(settled("idle"));
  expect(await notices(id)).toEqual([]);

  stripe.online = true;
  await sweep(stripe, 16);
  expect(await balance(id)).toBe(10);
});

it("starts again when someone saves the settings after a failure", async () => {
  const id = await fixture();
  const stripe = fakeStripe(declined);
  await sweep(stripe);
  stripe.charge = paid;
  await sweep(stripe, 16);
  expect(await balance(id)).toBe(0);

  await run(
    inControl(
      configured,
      Billing.use((service) =>
        service.updateRecharge(id, {
          enabled: true,
          threshold: 10,
          monthlyLimitCents: 1000,
        }),
      ),
      billingLayer(configured),
    ),
  );
  await sweep(stripe, 32);
  expect(await balance(id)).toBe(10);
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

  // The customer comes back and confirms it in the browser.
  await deliver(
    stripe,
    "payment_intent.succeeded",
    await stripe.customerConfirms(paid.result),
  );
  expect(await balance(id)).toBe(10);
  expect(await preference(id)).toEqual(settled("idle"));
});

it("stops when the bank still refuses after the customer came back", async () => {
  const id = await fixture();
  const stripe = fakeStripe(needsCustomer);
  await sweep(stripe);
  await deliver(
    stripe,
    "payment_intent.payment_failed",
    await stripe.customerConfirms({
      last_payment_error: { code: "payment_intent_authentication_failure" },
    }),
  );
  expect(await preference(id)).toEqual(settled("failed"));
  expect(await notices(id)).toEqual([
    "billing.recharge_requires_action",
    "billing.payment_failed",
  ]);
});
