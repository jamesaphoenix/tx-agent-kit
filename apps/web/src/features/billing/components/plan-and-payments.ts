import type { BillingCapabilitiesValue } from "@tx-agent-kit/application/api";
import type { Html } from "effect/ui/html";
import { SectionCard } from "@/components/shared/section-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export interface PlanAndPaymentsOptions<Msg> {
  readonly capabilities: BillingCapabilitiesValue | undefined;
  readonly busy: boolean;
  readonly error: string;
  readonly onCheckout: Msg;
  readonly onPortal: Msg;
  readonly onTopup: Msg;
}

export function PlanAndPayments<Msg>(
  h: Html.H<Msg>,
  options: PlanAndPaymentsOptions<Msg>,
) {
  const { capabilities, busy } = options;
  return SectionCard(
    h,
    {
      title: "Plan and payments",
      description:
        "Change your plan, manage payment details, or purchase credit top-ups.",
    },
    h.div.class("flex flex-wrap gap-3").children(
      // Not offered while a plan is running: a second one would bill twice.
      capabilities?.checkoutAvailable === false
        ? undefined
        : Button(h, {
            props: { disabled: !capabilities || busy },
            onPress: options.onCheckout,
          }).children("Choose a plan"),
      Button(h, {
        variant: "outline",
        props: { disabled: !capabilities?.portalAvailable || busy },
        onPress: options.onPortal,
      }).children("Manage subscription"),
      Button(h, {
        variant: "outline",
        props: { disabled: !capabilities?.topupAvailable || busy },
        onPress: options.onTopup,
      }).children("Buy credits"),
    ),
    options.error
      ? Alert(h, { variant: "destructive" })
          .attr("data-slot", "billing-action-error")
          .children(AlertDescription(h).children(options.error))
      : undefined,
  );
}
