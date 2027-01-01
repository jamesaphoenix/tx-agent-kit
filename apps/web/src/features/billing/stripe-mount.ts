import type { Stripe, StripeCardElement } from "@stripe/stripe-js";
import { Context, Effect, Layer, Schema } from "effect";
import { Command, Mount, UiSchema } from "effect/ui";
import { UiError } from "@/lib/errors";

export interface MountedStripeElement {
  readonly elementId: string;
  readonly unmount: () => void;
  readonly destroy: () => void;
}

/** A payment to confirm: with the card Stripe already has for it, or with one from the card form. */
export const CardPayment = Schema.Struct({
  publishableKey: Schema.String,
  clientSecret: Schema.String,
  cardElementId: Schema.optional(Schema.String),
});
export type CardPayment = typeof CardPayment.Type;

export interface StripeServiceShape {
  readonly mountCard: (options: {
    readonly publishableKey: string;
    readonly node: HTMLElement;
  }) => Effect.Effect<MountedStripeElement, UiError>;
  readonly confirmCardPayment: (
    payment: CardPayment,
  ) => Effect.Effect<void, UiError>;
}

export class StripeService extends Context.Service<
  StripeService,
  StripeServiceShape
>()("@tx-agent-kit/web/features/billing/stripe-mount/StripeService") {}

const loadStripeInstance = (
  publishableKey: string,
): Effect.Effect<Stripe, UiError> =>
  Effect.tryPromise({
    try: async () => {
      const { loadStripe } = await import("@stripe/stripe-js");
      return loadStripe(publishableKey);
    },
    catch: (err) =>
      new UiError({
        code: "StripeLoadError",
        message:
          err instanceof Error ? err.message : "Failed to load Stripe.js.",
      }),
  }).pipe(
    Effect.flatMap((stripe) =>
      stripe
        ? Effect.succeed(stripe)
        : Effect.fail(
            new UiError({
              code: "StripeUnavailable",
              message: "Payment confirmation is unavailable.",
            }),
          ),
    ),
  );

export const StripeServiceLive: Layer.Layer<StripeService> = Layer.sync(
  StripeService,
  () => {
    const mountedCards = new Map<
      string,
      { readonly stripe: Stripe; readonly card: StripeCardElement }
    >();
    let elementSeq = 0;

    return {
      mountCard: ({ publishableKey, node }) =>
        Effect.gen(function* () {
          const stripe = yield* loadStripeInstance(publishableKey);
          const card: StripeCardElement = stripe.elements().create("card");
          card.mount(node);
          const elementId = `stripe-card-${++elementSeq}`;
          mountedCards.set(elementId, { stripe, card });
          return {
            elementId,
            unmount: () => {
              mountedCards.delete(elementId);
              card.unmount();
            },
            destroy: () => {
              mountedCards.delete(elementId);
              card.destroy();
            },
          };
        }),

      confirmCardPayment: ({ publishableKey, clientSecret, cardElementId }) =>
        Effect.gen(function* () {
          const mounted =
            cardElementId !== undefined
              ? mountedCards.get(cardElementId)
              : undefined;
          if (cardElementId !== undefined && mounted === undefined) {
            return yield* new UiError({
              code: "StripeCardNotMounted",
              message: "The card form was closed. Open it and try again.",
            });
          }
          const stripe = mounted
            ? mounted.stripe
            : yield* loadStripeInstance(publishableKey);
          const result = yield* Effect.tryPromise({
            try: async () => {
              if (mounted)
                return stripe.confirmCardPayment(clientSecret, {
                  payment_method: { card: mounted.card },
                });
              // A payment that failed lost its card. Stripe only names that card in the error.
              const { error, paymentIntent } =
                await stripe.retrievePaymentIntent(clientSecret);
              if (error) return { error };
              const card = paymentIntent.last_payment_error?.payment_method?.id;
              return stripe.confirmCardPayment(
                clientSecret,
                card ? { payment_method: card } : undefined,
              );
            },
            catch: (err) =>
              new UiError({
                code: "StripeConfirmError",
                message:
                  err instanceof Error
                    ? err.message
                    : "Payment confirmation failed.",
              }),
          });
          if (result.error) {
            return yield* new UiError({
              code: result.error.code ?? "StripePaymentError",
              message: result.error.message ?? "Payment confirmation failed.",
            });
          }
        }),
    };
  },
);

export const StripeMountEvent = UiSchema.TaggedEnum({
  Ready: { cardElementId: Schema.String },
  Failed: { message: Schema.String },
});
export type StripeMountEvent = typeof StripeMountEvent.Type;

const releaseMountedCard = (handle: MountedStripeElement) =>
  Effect.sync(() => {
    handle.unmount();
    handle.destroy();
  });

/**
 * Effect UI Mount encapsulating Stripe Elements inside the element's Effect Scope.
 * Guarantees deterministic unmount and destroy when the host node leaves the DOM.
 */
export const StripeMount = Mount.make(
  "StripeMount",
  { args: { publishableKey: Schema.String } },
  (node: HTMLElement, { publishableKey }) =>
    Effect.gen(function* () {
      const stripe = yield* StripeService;
      const mounted = yield* Effect.acquireRelease(
        stripe.mountCard({ publishableKey, node }),
        releaseMountedCard,
      );
      return StripeMountEvent.Ready({ cardElementId: mounted.elementId });
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed(StripeMountEvent.Failed({ message: error.message })),
      ),
    ),
);

export class ConfirmCardPaymentCommand extends Command.Service<ConfirmCardPaymentCommand>()(
  "billing/ConfirmCardPayment",
  { args: CardPayment, success: Schema.Void, error: UiError },
) {
  static readonly layer = this.toLayer(
    Effect.map(StripeService, (stripe) => stripe.confirmCardPayment),
  );
}
