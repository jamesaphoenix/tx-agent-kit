import { StripePayments } from "@tx-agent-kit/billing";
import { DomainError, failure, run, type JsonObject } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Effect, Layer } from "effect";
import { expect, it } from "vitest";
import { createApplication } from "../application";
import { sweepRecharge } from "./billing-events";

const configured = {
  ...env,
  STRIPE_SECRET_KEY: "fixture",
  STRIPE_TOPUP_PRICE_ID: "price_fixture",
  STRIPE_TOPUP_CREDITS: "10",
  LOCAL_EXTERNAL_EFFECTS: "true",
};

/** An organization below its recharge threshold with a saved card. */
const fixture = async () => {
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

const unused = () => Effect.fail(failure("unavailable", "Not used"));

/** Sweep with a Stripe whose off-session charge fails with this serialised error. */
const sweepWithChargeFailure = (cause: JsonObject) =>
  run(
    sweepRecharge(
      env.SHARD_0,
      configured,
      Layer.succeed(StripePayments, {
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
            invoice_settings: { default_payment_method: "pm_fixture" },
          }),
        intent: unused,
        charge: () =>
          Effect.fail(
            new DomainError({
              code: "unavailable",
              message: "Stripe failed",
              cause,
            }),
          ),
        createCustomer: unused,
        createPortalSession: unused,
        createCheckoutSession: unused,
        listInvoices: unused,
      }),
      "shard-0",
    ),
  );

const preference = (tenantId: string) =>
  env.CONTROL_DB.prepare(
    "SELECT status, pending_payment_intent_id FROM billing_preferences WHERE tenant_id = ?",
  )
    .bind(tenantId)
    .first<{ status: string; pending_payment_intent_id: string | null }>();

const billingEvents = async (tenantId: string) =>
  (
    await env.SHARD_0.prepare(
      "SELECT type FROM domain_events WHERE tenant_id = ? AND type LIKE 'billing.%'",
    )
      .bind(tenantId)
      .all<{ type: string }>()
  ).results.map((row) => row.type);

it("keeps auto-recharge on and stays quiet when the charge outcome is unknown", async () => {
  const id = await fixture();
  await sweepWithChargeFailure({
    type: "StripeConnectionError",
    message: "Request timed out",
  });
  expect(await preference(id)).toEqual({
    status: "idle",
    pending_payment_intent_id: null,
  });
  expect(await billingEvents(id)).toEqual([]);
});

it("marks recharge failed and notifies the tenant when the card is declined", async () => {
  const id = await fixture();
  await sweepWithChargeFailure({
    type: "StripeCardError",
    payment_intent: {
      id: `pi_${id}`,
      status: "requires_payment_method",
      client_secret: "secret_declined",
    },
  });
  expect(await preference(id)).toEqual({
    status: "failed",
    pending_payment_intent_id: null,
  });
  expect(await billingEvents(id)).toEqual(["billing.payment_failed"]);
});

it("keeps 3DS recovery when the declined intent requires action", async () => {
  const id = await fixture();
  await sweepWithChargeFailure({
    payment_intent: {
      id: `pi_${id}`,
      status: "requires_action",
      client_secret: "secret_action",
    },
  });
  expect(await preference(id)).toEqual({
    status: "requires_action",
    pending_payment_intent_id: `pi_${id}`,
  });
  expect(await billingEvents(id)).toEqual(["billing.recharge_requires_action"]);
});
