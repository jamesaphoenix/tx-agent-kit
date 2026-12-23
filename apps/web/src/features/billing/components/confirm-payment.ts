import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { type CardPayment, StripeMount, type StripeMountEvent } from "../stripe-mount";

export interface ConfirmPaymentOptions<Msg> {
  readonly payment: CardPayment;
  readonly cardFormOpen: boolean;
  /** Null until Stripe has drawn the card form. */
  readonly cardElementId: string | null;
  readonly busy: boolean;
  readonly error: string;
  readonly onConfirm: (payment: CardPayment) => Msg;
  readonly onToggleCardForm: Msg;
  readonly onMountEvent: (event: StripeMountEvent) => Msg;
}

/** For an automatic recharge that waits until the customer has confirmed it with their bank. */
export function ConfirmPayment<Msg>(
  h: Html.H<Msg>,
  options: ConfirmPaymentOptions<Msg>,
) {
  const { payment, cardFormOpen, cardElementId, error } = options;
  const waitsForStripe = cardFormOpen && cardElementId === null;
  const disabled = options.busy || waitsForStripe;
  return h.form
    .class("space-y-3 rounded-lg border p-4")
    .attr("data-slot", "confirm-payment")
    .on(
      "submit",
      () =>
        disabled
          ? undefined
          : options.onConfirm(
              cardElementId === null ? payment : { ...payment, cardElementId },
            ),
      { preventDefault: true },
    )
    .children(
      h.div.class("space-y-1").children(
        h.h3.class("text-sm font-medium").children("Confirm a payment"),
        h.p
          .class("text-sm text-muted-foreground")
          .children(
            "Your bank wants you to confirm the last automatic recharge. You get the credits once you do.",
          ),
      ),
      cardFormOpen
        ? h.div
            .class("rounded-lg border border-border bg-background p-3")
            .attr("data-slot", "stripe-card-mount")
            .onMount(
              StripeMount({ publishableKey: payment.publishableKey }).pipe(
                Mount.map(options.onMountEvent),
              ),
            )
        : undefined,
      waitsForStripe && !error
        ? h.p
            .class("text-xs text-muted-foreground")
            .children("Loading the card form...")
        : undefined,
      error
        ? Alert(h, { variant: "destructive" }).children(
            AlertDescription(h).children(error),
          )
        : undefined,
      h.div.class("flex flex-wrap gap-3").children(
        Button(h, { props: { type: "submit", disabled } }).children(
          "Confirm payment",
        ),
        Button(h, {
          variant: "outline",
          props: { disabled: options.busy },
          onPress: options.onToggleCardForm,
        }).children(cardFormOpen ? "Use the saved card" : "Pay with another card"),
      ),
    );
}
