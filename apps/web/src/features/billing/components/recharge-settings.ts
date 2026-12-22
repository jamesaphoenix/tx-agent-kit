import type { BillingPreferenceAdmin } from "@tx-agent-kit/application/api";
import type { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/shared/command-form";
import { QueryView } from "@/components/shared/query-view";
import { SectionCard } from "@/components/shared/section-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { KnownClientError } from "@/lib/errors";

export interface RechargeSettingsOptions<Msg, E> {
  readonly recharge: AsyncResult.AsyncResult<BillingPreferenceAdmin, E>;
  /** What the user has typed; null means they have not changed that field. */
  readonly draft: {
    readonly enabled: boolean | null;
    readonly threshold: string | null;
    readonly monthlyLimit: string | null;
  };
  readonly topupAvailable: boolean;
  readonly stripeKey: string | null;
  /** The card form has its own confirm button, so this one hides while it is open. */
  readonly cardFormOpen: boolean;
  readonly busy: boolean;
  readonly error: string;
  readonly onSubmit: Msg;
  readonly onToggleEnabled: (checked: boolean) => Msg;
  readonly onThreshold: (value: string) => Msg;
  readonly onMonthlyLimit: (value: string) => Msg;
  readonly onConfirmPayment: (payment: {
    readonly publishableKey: string;
    readonly clientSecret: string;
  }) => Msg;
}

export function RechargeSettings<Msg, E extends KnownClientError>(
  h: Html.H<Msg>,
  options: RechargeSettingsOptions<Msg, E>,
) {
  return SectionCard(
    h,
    {
      title: "Automatic credit recharge",
      description:
        "Add credits using your saved payment method when your balance runs low.",
    },
    QueryView(h, options.recharge, {
      render: (pref) => {
        const enabled = options.draft.enabled ?? pref.enabled;
        const threshold = options.draft.threshold ?? String(pref.threshold);
        const limit =
          options.draft.monthlyLimit ?? String(pref.monthlyLimitCents / 100);
        return h.div.class("space-y-4").children(
          h.div.class("flex items-center gap-2").children(
            h.span
              .class("text-xs text-muted-foreground")
              .children("Status:"),
            Badge(h, {
              variant: "secondary",
              class: "capitalize",
            }).children(pref.status.replaceAll("_", " ")),
          ),
          pref.status === "failed"
            ? Alert(h, { variant: "destructive" }).children(
                AlertDescription(h).children(
                  "Your saved card could not be charged, so automatic recharge has stopped. Add a working card under Manage subscription, then save these settings to start again.",
                ),
              )
            : undefined,
          !options.cardFormOpen &&
            pref.status === "requires_action" &&
            pref.clientSecret &&
            options.stripeKey
            ? Button(h, {
                props: { disabled: options.busy },
                onPress: options.onConfirmPayment({
                  publishableKey: options.stripeKey,
                  clientSecret: pref.clientSecret,
                }),
              }).children("Confirm payment")
            : undefined,
          CommandFormView(
            h,
            {
              submitting: options.busy,
              submitLabel: "Save recharge settings",
              submitDisabled: !options.topupAvailable,
              error: options.error,
              onSubmit: options.onSubmit,
            },
            Field(h, { orientation: "horizontal" }).children(
              Switch(h, {
                props: {
                  checked: enabled,
                  disabled: !options.topupAvailable,
                },
                onToggle: ({ checked }) =>
                  options.onToggleEnabled(checked),
              }).attr("id", "automatic-recharge"),
              FieldLabel(h)
                .attr("for", "automatic-recharge")
                .children("Enable automatic recharge"),
            ),
            h.div.class("grid max-w-2xl gap-4 sm:grid-cols-2").children(
              Field(h).children(
                FieldLabel(h)
                  .attr("for", "recharge-threshold")
                  .children("Recharge below this credit balance"),
                Input(h, {
                  props: {
                    value: threshold,
                    disabled: options.busy,
                  },
                  onUpdate: ({ value }) =>
                    options.onThreshold(value),
                }).attrs({
                  id: "recharge-threshold",
                  type: "number",
                  min: "1",
                  step: "1",
                }),
              ),
              Field(h).children(
                FieldLabel(h)
                  .attr("for", "recharge-limit")
                  .children("Monthly purchase limit (billing currency)"),
                Input(h, {
                  props: { value: limit, disabled: options.busy },
                  onUpdate: ({ value }) =>
                    options.onMonthlyLimit(value),
                }).attrs({
                  id: "recharge-limit",
                  type: "number",
                  min: "0.01",
                  step: "0.01",
                }),
              ),
            ),
          ),
        );
      },
    }),
  );
}
