import { applyStripeEvent, constructStripeWebhookEvent } from "@tx-agent-kit/application";
import {
  failure,
  failureResponse,
  observe,
  run,
  traceCarrier,
  type AppEnv,
} from "@tx-agent-kit/runtime";
import { Effect } from "effect";

export const handleStripeWebhook = async (
  request: Request,
  env: AppEnv,
): Promise<Response> => {
  const { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET } = env;
  if (!STRIPE_SECRET_KEY || !STRIPE_WEBHOOK_SECRET)
    throw failure("unavailable", "Billing is not set up.");
  const signature = request.headers.get("stripe-signature");
  if (!signature) return failureResponse("invalid", "The Stripe signature is missing.");
  const body = await request.text();

  const receive = Effect.gen(function* () {
    const event = yield* Effect.tryPromise({
      try: () =>
        constructStripeWebhookEvent({
          secretKey: STRIPE_SECRET_KEY,
          webhookSecret: STRIPE_WEBHOOK_SECRET,
          body,
          signature,
        }),
      catch: (error) => failure("invalid", "The Stripe signature is wrong.", error),
    }).pipe(
      // Anybody can send this. But when Stripe did, no payment arrives until somebody looks into it.
      Effect.tapError((error) =>
        Effect.logError("A Stripe event was refused. Is STRIPE_WEBHOOK_SECRET right?", error),
      ),
    );
    // Whatever the reason, it is ours to solve, and Stripe sends the event again.
    yield* Effect.mapError(applyStripeEvent(env, event), (error) =>
      failure("unavailable", `Stripe's event ${event.type} could not be processed.`, error),
    );
  });
  await run(observe(receive, "stripe.event", env, traceCarrier(request.headers)));
  return Response.json({ received: true });
};
