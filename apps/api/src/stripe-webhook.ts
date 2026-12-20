import { applyStripeEvent, stripeClient } from "@tx-agent-kit/application";
import { run, type AppEnv } from "@tx-agent-kit/runtime";
import Stripe from "stripe";

export const handleStripeWebhook = async (
  request: Request,
  env: AppEnv,
): Promise<Response> => {
  if (!env.STRIPE_SECRET_KEY || !env.STRIPE_WEBHOOK_SECRET) {
    return Response.json({ error: "Billing unavailable" }, { status: 503 });
  }
  const signature = request.headers.get("stripe-signature");
  if (!signature) {
    return Response.json({ error: "Signature required" }, { status: 400 });
  }
  let event: Stripe.Event;
  try {
    event = await stripeClient(
      env.STRIPE_SECRET_KEY,
    ).webhooks.constructEventAsync(
      await request.text(),
      signature,
      env.STRIPE_WEBHOOK_SECRET,
      undefined,
      Stripe.createSubtleCryptoProvider(),
    );
  } catch {
    return Response.json({ error: "Invalid signature" }, { status: 400 });
  }
  try {
    // applyStripeEvent updates subscription state, credit ledger, and captures
    // subscription.cancellation_details (reason, feedback, comment) in feedback_cancellation_details.
    await run(applyStripeEvent(env, event));
    return Response.json({ received: true });
  } catch (error) {
    console.error("Stripe webhook failed", error);
    return Response.json(
      { error: "Webhook processing failed; retry delivery" },
      { status: 503 },
    );
  }
};
