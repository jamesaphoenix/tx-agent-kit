import { Schema } from "effect";
import { Command, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AdminGate } from "@/components/shared/admin-gate";
import { PageHeader, StatCard } from "@/components/shared/section-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ToastProvider, toast } from "@/components/ui/sonner";
import { CreditsQuery } from "@/features/credits/queries";
import { formatErrorMessage } from "@/lib/errors";
import { Icon } from "@/lib/icon";
import {
  CircleCheckIcon,
  CreditCardIcon,
  InfoIcon,
  PieChartIcon,
} from "@/lib/icons";
import { ConfirmPayment } from "./components/confirm-payment";
import { InvoiceHistory } from "./components/invoice-history";
import { PlanAndPayments } from "./components/plan-and-payments";
import { RechargeSettings } from "./components/recharge-settings";
import {
  BillingCapabilitiesQuery,
  BillingCheckoutCommand,
  BillingHistoryQuery,
  BillingPortalCommand,
  BillingQuery,
  BillingRechargeQuery,
  BillingTopupCommand,
  FollowPaymentCommand,
  StripePublicKeyQuery,
  UpdateRechargeCommand,
} from "./queries";
import {
  CardPayment,
  ConfirmCardPaymentCommand,
  StripeMountEvent,
} from "./stripe-mount";

const BillingMessage = UiSchema.TaggedEnum({
  ClickedCheckout: {},
  ClickedPortal: {},
  ClickedTopup: {},
  RedirectReady: { url: Schema.String },
  ToggledRechargeEnabled: { checked: Schema.Boolean },
  UpdatedThreshold: { value: Schema.String },
  UpdatedMonthlyLimit: { value: Schema.String },
  SubmittedRecharge: {},
  SavedRecharge: {},
  ToggledCardForm: {},
  StripeMountUpdated: { event: StripeMountEvent },
  ClickedConfirmPayment: { payment: CardPayment },
  ConfirmedPayment: { clientSecret: Schema.String },
  ConfirmFailed: { message: Schema.String },
  ActionFailed: { message: Schema.String },
  RechargeFailed: { message: Schema.String },
});

type BillingMessage = typeof BillingMessage.Type;

const redirectHandlers = {
  onSuccess: ({ url }: { readonly url: string }) =>
    BillingMessage.RedirectReady({ url }),
  onFailure: (err: Parameters<typeof formatErrorMessage>[0]) =>
    BillingMessage.ActionFailed({ message: formatErrorMessage(err) }),
};

interface RechargeDefaults {
  readonly enabled: boolean;
  readonly threshold: number;
  readonly monthlyLimitCents: number;
}

function parseRechargePayload(
  draft: {
    readonly enabledDraft: boolean | null;
    readonly thresholdDraft: string | null;
    readonly limitDraft: string | null;
  },
  current: RechargeDefaults | undefined,
):
  | { readonly ok: true; readonly payload: RechargeDefaults }
  | { readonly ok: false; readonly error: string } {
  const enabled = draft.enabledDraft ?? current?.enabled ?? false;
  const threshold = Number(
    draft.thresholdDraft ?? String(current?.threshold ?? 100),
  );
  const defaultLimitDollars = (current?.monthlyLimitCents ?? 10000) / 100;
  const monthlyLimitCents = Math.round(
    Number(draft.limitDraft ?? String(defaultLimitDollars)) * 100,
  );
  const valid =
    Number.isInteger(threshold) &&
    threshold > 0 &&
    Number.isInteger(monthlyLimitCents) &&
    monthlyLimitCents > 0;
  if (!valid) {
    return {
      ok: false,
      error: "Enter positive values for threshold and monthly limit.",
    };
  }
  return { ok: true, payload: { enabled, threshold, monthlyLimitCents } };
}

interface BillingQueries {
  readonly capabilities: { readonly _tag: string; readonly value?: { readonly message: string | null; readonly checkoutAvailable: boolean; readonly portalAvailable: boolean; readonly topupAvailable: boolean } };
  readonly subscription: { readonly _tag: string; readonly value?: ReadonlyArray<{ readonly status: string }> };
  readonly credits: { readonly _tag: string; readonly value?: { readonly balance: number } };
  readonly stripeKey: { readonly _tag: string; readonly value?: { readonly key: string | null } };
  readonly recharge?: { readonly _tag: string; readonly value?: { readonly status: string; readonly clientSecret: string | null } } | undefined;
}

function queryValueOrUndefined<T>(
  query: { readonly _tag: string; readonly value?: T } | undefined,
): T | undefined {
  return query?._tag === "Success" ? query.value : undefined;
}

function deriveBillingSummary(
  queries: BillingQueries,
  confirmedPayment: string | null,
) {
  const caps = queryValueOrUndefined(queries.capabilities);
  const subs = queryValueOrUndefined(queries.subscription);
  const credits = queryValueOrUndefined(queries.credits);
  const stripeKeyVal = queryValueOrUndefined(queries.stripeKey);
  const rechargeVal = queryValueOrUndefined(queries.recharge);

  const subStatus =
    subs !== undefined ? (subs[0]?.status ?? "Free") : "Loading...";
  const balance =
    credits !== undefined ? credits.balance.toLocaleString() : "...";
  const stripeKey = stripeKeyVal?.key ?? null;
  const pendingClientSecret =
    rechargeVal?.status === "requires_action" &&
    rechargeVal.clientSecret !== confirmedPayment
      ? rechargeVal.clientSecret
      : null;

  return { caps, subStatus, balance, stripeKey, pendingClientSecret };
}

function renderBillingAlerts(
  h: Html.H<BillingMessage>,
  paid: boolean,
  capabilityMessage: string | null | undefined,
) {
  return [
    paid
      ? Alert(h).children(
          Icon(h, CircleCheckIcon),
          AlertTitle(h).children("Payment received"),
          AlertDescription(h).children(
            "Your plan and credits update here within a minute.",
          ),
        )
      : undefined,
    capabilityMessage
      ? Alert(h).children(
          Icon(h, InfoIcon),
          AlertDescription(h).children(capabilityMessage),
        )
      : undefined,
  ];
}

export const BillingPage = Html.component({
  name: "BillingPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    admin: Schema.Boolean,
    /** The customer comes back from a payment on Stripe's own page. */
    paid: Schema.Boolean,
  }),
  model: Schema.Struct({
    busyAction: Schema.Boolean,
    enabledDraft: Schema.NullOr(Schema.Boolean),
    thresholdDraft: Schema.NullOr(Schema.String),
    limitDraft: Schema.NullOr(Schema.String),
    rechargeError: Schema.String,
    confirmError: Schema.String,
    cardFormOpen: Schema.Boolean,
    cardElementId: Schema.NullOr(Schema.String),
    /** The API still calls this payment unconfirmed until Stripe has told it. */
    confirmedPayment: Schema.NullOr(Schema.String),
  }),
  message: BillingMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    capabilities: {
      query: BillingCapabilitiesQuery,
      args: ({ props }) => ({ tenantId: props.tenantId }),
    },
    subscription: {
      query: BillingQuery,
      args: ({ props }) => ({ tenantId: props.tenantId }),
    },
    credits: {
      query: CreditsQuery,
      args: ({ props }) => ({ tenantId: props.tenantId }),
    },
    recharge: {
      query: BillingRechargeQuery,
      args: ({ props }) => (props.admin ? { tenantId: props.tenantId } : undefined),
    },
    stripeKey: {
      query: StripePublicKeyQuery,
      args: ({ props }) => ({ tenantId: props.tenantId }),
    },
    invoices: {
      query: BillingHistoryQuery,
      args: ({ props }) => (props.admin ? { tenantId: props.tenantId } : undefined),
    },
  },
}).make({
  init: ($) => {
    const page = $.set({
      busyAction: false,
      enabledDraft: null,
      thresholdDraft: null,
      limitDraft: null,
      rechargeError: "",
      confirmError: "",
      cardFormOpen: false,
      cardElementId: null,
      confirmedPayment: null,
    });
    const { tenantId, paid } = $.props;
    return paid ? page.run(FollowPaymentCommand.make({ tenantId })) : page;
  },
  head: () => [Head.title("Billing")],
  update: ($, message) =>
    BillingMessage.match(message, {
      ClickedCheckout: () =>
        $.evolve({ busyAction: true }).run(
          BillingCheckoutCommand.make({
            params: { tenantId: $.props.tenantId },
          }).pipe(Command.match(redirectHandlers)),
        ),
      ClickedPortal: () =>
        $.evolve({ busyAction: true }).run(
          BillingPortalCommand.make({
            params: { tenantId: $.props.tenantId },
          }).pipe(Command.match(redirectHandlers)),
        ),
      ClickedTopup: () =>
        $.evolve({ busyAction: true }).run(
          BillingTopupCommand.make({
            params: { tenantId: $.props.tenantId },
          }).pipe(Command.match(redirectHandlers)),
        ),
      RedirectReady: ({ url }) =>
        $.evolve({ busyAction: false }).run(
          Router.Load.make({ href: url }).pipe(Command.asNoop),
        ),
      ToggledRechargeEnabled: ({ checked }) =>
        $.evolve({ enabledDraft: checked, rechargeError: "" }),
      UpdatedThreshold: ({ value }) =>
        $.evolve({ thresholdDraft: value, rechargeError: "" }),
      UpdatedMonthlyLimit: ({ value }) =>
        $.evolve({ limitDraft: value, rechargeError: "" }),
      SubmittedRecharge: () => {
        const current =
          $.queries.recharge !== undefined &&
          $.queries.recharge._tag === "Success"
            ? $.queries.recharge.value
            : undefined;
        const parsed = parseRechargePayload($.model, current);
        if (!parsed.ok) {
          return $.evolve({ rechargeError: parsed.error });
        }
        return $.evolve({ busyAction: true, rechargeError: "" }).run(
          UpdateRechargeCommand.make({
            params: { tenantId: $.props.tenantId },
            payload: parsed.payload,
          }).pipe(
            Command.match({
              onSuccess: () => BillingMessage.SavedRecharge(),
              onFailure: (err) =>
                BillingMessage.RechargeFailed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        );
      },
      SavedRecharge: () =>
        $.send(
          ToastProvider,
          toast.success({
            id: "recharge-saved",
            title: "Automatic recharge settings saved.",
          }),
        ).evolve({ busyAction: false, rechargeError: "" }),
      ToggledCardForm: () =>
        $.evolve({
          cardFormOpen: !$.model.cardFormOpen,
          cardElementId: null,
          confirmError: "",
        }),
      StripeMountUpdated: ({ event }) =>
        StripeMountEvent.match(event, {
          Ready: ({ cardElementId }) => $.evolve({ cardElementId }),
          Failed: ({ message: confirmError }) => $.evolve({ confirmError }),
        }),
      ClickedConfirmPayment: ({ payment }) =>
        $.evolve({ busyAction: true, confirmError: "" }).run(
          ConfirmCardPaymentCommand.make(payment).pipe(
            Command.match({
              onSuccess: () => BillingMessage.ConfirmedPayment(payment),
              onFailure: ({ message: error }) =>
                BillingMessage.ConfirmFailed({ message: error }),
            }),
          ),
        ),
      ConfirmedPayment: ({ clientSecret }) =>
        $.send(
          ToastProvider,
          toast.success({
            id: "payment-confirmed",
            title: "Payment confirmed.",
            description: "Your credits arrive within a minute.",
          }),
        )
          .evolve({
            busyAction: false,
            cardFormOpen: false,
            cardElementId: null,
            confirmedPayment: clientSecret,
          })
          .run(FollowPaymentCommand.make({ tenantId: $.props.tenantId })),
      ConfirmFailed: ({ message: confirmError }) =>
        $.evolve({ busyAction: false, confirmError }),
      ActionFailed: ({ message: description }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "billing-error",
            title: "Billing error",
            description,
          }),
        ).evolve({ busyAction: false }),
      RechargeFailed: ({ message: rechargeError }) =>
        $.evolve({ busyAction: false, rechargeError }),
    }),
  view: (h, model) => {
    const { caps, subStatus, balance, stripeKey, pendingClientSecret } =
      deriveBillingSummary(h.queries, model.confirmedPayment);

    const confirmPaymentSlot =
      stripeKey && pendingClientSecret
        ? ConfirmPayment(h, {
            payment: {
              publishableKey: stripeKey,
              clientSecret: pendingClientSecret,
            },
            cardFormOpen: model.cardFormOpen,
            cardElementId: model.cardElementId,
            busy: model.busyAction,
            error: model.confirmError,
            onConfirm: (payment) =>
              BillingMessage.ClickedConfirmPayment({ payment }),
            onToggleCardForm: BillingMessage.ToggledCardForm(),
            onMountEvent: (event) =>
              BillingMessage.StripeMountUpdated({ event }),
          })
        : undefined;

    return h.section.class("space-y-6 px-5 pb-8 md:px-7").children(
      PageHeader(h, {
        eyebrow: "Subscription & payments",
        title: "Billing",
        description:
          "Manage your plan, credit purchases, recharge rules, and invoices.",
      }),
      h.div.class("grid gap-4 sm:grid-cols-2").children(
        StatCard(h, {
          label: "Current subscription",
          value: subStatus,
          detail: "Organization billing tier",
          icon: CreditCardIcon,
        }),
        StatCard(h, {
          label: "Available credits",
          value: balance,
          detail: "Current organization balance",
          icon: PieChartIcon,
        }),
      ),
      ...renderBillingAlerts(h, h.props.paid, caps?.message),
      AdminGate(
        h,
        {
          allowed: h.props.admin,
          message: "Ask an organization administrator to manage billing.",
        },
        PlanAndPayments(h, {
          capabilities: caps,
          busy: model.busyAction,
          onCheckout: BillingMessage.ClickedCheckout(),
          onPortal: BillingMessage.ClickedPortal(),
          onTopup: BillingMessage.ClickedTopup(),
        }),
        h.queries.recharge !== undefined
          ? RechargeSettings(
              h,
              {
                recharge: h.queries.recharge,
                draft: {
                  enabled: model.enabledDraft,
                  threshold: model.thresholdDraft,
                  monthlyLimit: model.limitDraft,
                },
                topupAvailable: caps?.topupAvailable ?? false,
                busy: model.busyAction,
                error: model.rechargeError,
                onSubmit: BillingMessage.SubmittedRecharge(),
                onToggleEnabled: (checked) =>
                  BillingMessage.ToggledRechargeEnabled({ checked }),
                onThreshold: (value) =>
                  BillingMessage.UpdatedThreshold({ value }),
                onMonthlyLimit: (value) =>
                  BillingMessage.UpdatedMonthlyLimit({ value }),
              },
              confirmPaymentSlot,
            )
          : undefined,
        h.queries.invoices !== undefined
          ? InvoiceHistory(h, h.queries.invoices)
          : undefined,
      ),
    );
  },
});
