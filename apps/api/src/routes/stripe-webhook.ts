import { applyStripeEvent, stripeClient } from "@tx-agent-kit/application";
import {
  failureResponse,
  fromCause,
  run,
  type AppEnv,
} from "@tx-agent-kit/runtime";
import Stripe from "stripe";

export const handleStripeWebhook = async (
  request: Request,
  env: AppEnv,
): Promise<Response> => {
  if (!env.STRIPE_SECRET_KEY || !env.STRIPE_WEBHOOK_SECRET) {
    return failureResponse("unavailable", "Billing is not set up.");
  }
  const signature = request.headers.get("stripe-signature");
  if (!signature) {
    return failureResponse("invalid", "The Stripe signature is missing.");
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
    return failureResponse("invalid", "The Stripe signature is wrong.");
  }
  try {
    await run(applyStripeEvent(env, event));
    return Response.json({ received: true });
  } catch (error) {
    // The error itself can quote customer data.
    const { code } = fromCause(error);
    console.error("Stripe webhook failed", { type: event.type, code });
    // Stripe sends the event again.
    return failureResponse("unavailable", "The event could not be processed.");
  }
};
