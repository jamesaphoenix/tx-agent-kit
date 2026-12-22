import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Button } from "@/components/ui/button";
import { StripeMount, type StripeMountEvent } from "../stripe-mount";

export interface StripeCardFormOptions<Msg> {
  readonly publishableKey: string;
  /** Set only while a payment is waiting for the customer to confirm it. */
  readonly clientSecret: string | null;
  readonly cardElementId: string | null;
  readonly status: string;
  readonly busy: boolean;
  readonly onMountEvent: (event: typeof StripeMountEvent.Type) => Msg;
  readonly onConfirmPayment: (payment: {
    readonly publishableKey: string;
    readonly clientSecret: string;
    readonly cardElementId: string;
  }) => Msg;
}

export function StripeCardForm<Msg>(
  h: Html.H<Msg>,
  options: StripeCardFormOptions<Msg>,
) {
  return h.form
    .class("mt-4 space-y-3")
    .attr("data-slot", "stripe-card-form")
    .on(
      "submit",
      () =>
        options.clientSecret !== null &&
        options.cardElementId !== null
          ? options.onConfirmPayment({
              publishableKey: options.publishableKey,
              clientSecret: options.clientSecret,
              cardElementId: options.cardElementId,
            })
          : undefined,
      { preventDefault: true },
    )
    .children(
      h.div
        .class("rounded-lg border border-border bg-background p-3")
        .attr("data-slot", "stripe-card-mount")
        .onMount(
          StripeMount({
            publishableKey: options.publishableKey,
            ...(options.clientSecret !== null
              ? { clientSecret: options.clientSecret }
              : {}),
          }).pipe(
            Mount.map((event) =>
              options.onMountEvent(event),
            ),
          ),
        ),
      options.status
        ? h.p
            .class("text-xs text-muted-foreground")
            .children(options.status)
        : undefined,
      Button(h, {
        props: {
          type: "submit",
          disabled:
            options.busy ||
            options.cardElementId === null ||
            options.clientSecret === null,
        },
      }).children(
        options.busy ? "Confirming..." : "Confirm payment",
      ),
    );
}
