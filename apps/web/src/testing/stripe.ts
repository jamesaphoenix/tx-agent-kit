import { Effect, Layer } from "effect";
import { StripeService, type StripeServiceShape } from "@/lib/stripe-mount";

export function StripeServiceTest(
  overrides: Partial<StripeServiceShape> = {},
): Layer.Layer<StripeService> {
  let seq = 0;
  return Layer.succeed(StripeService, {
    mountCard: ({ node }) =>
      Effect.sync(() => {
        const elementId = `test-stripe-card-${++seq}`;
        node.setAttribute("data-stripe-mounted", "true");
        node.setAttribute("data-stripe-element-id", elementId);
        return {
          elementId,
          unmount: () => {
            node.removeAttribute("data-stripe-mounted");
            node.removeAttribute("data-stripe-element-id");
          },
          destroy: () => {
            node.removeAttribute("data-stripe-mounted");
            node.removeAttribute("data-stripe-element-id");
          },
        };
      }),
    confirmCardPayment: () => Effect.void,
    ...overrides,
  });
}
