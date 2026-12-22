import { Schema } from "effect";
import { Command, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AdminGate } from "@/components/shared/admin-gate";
import { PageHeader, StatCard } from "@/components/shared/section-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ToastProvider, toast } from "@/components/ui/sonner";
import { CreditsQuery } from "@/features/credits/queries";
import { formatErrorMessage } from "@/lib/errors";
import { Icon } from "@/lib/icon";
import { CreditCardIcon, InfoIcon, PieChartIcon } from "@/lib/icons";
import { InvoiceHistory } from "./components/invoice-history";
import { PlanAndPayments } from "./components/plan-and-payments";
import { RechargeSettings } from "./components/recharge-settings";
import { StripeCardForm } from "./components/stripe-card-form";
import {
  BillingCapabilitiesQuery,
  BillingCheckoutCommand,
  BillingHistoryQuery,
  BillingPortalCommand,
  BillingQuery,
  BillingRechargeQuery,
  BillingTopupCommand,
  StripePublicKeyQuery,
  UpdateRechargeCommand,
} from "./queries";
import { ConfirmCardPaymentCommand, StripeMountEvent } from "./stripe-mount";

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
  ToggledCardWidget: {},
  StripeMountUpdated: { event: StripeMountEvent },
  ClickedConfirmPayment: {
    publishableKey: Schema.String,
    clientSecret: Schema.String,
    cardElementId: Schema.optional(Schema.String),
  },
  ConfirmedPayment: {},
  ActionFailed: { message: Schema.String },
  RechargeFailed: { message: Schema.String },
});

export const BillingPage = Html.component({
  name: "BillingPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    admin: Schema.Boolean,
  }),
  model: Schema.Struct({
    busyAction: Schema.Boolean,
    enabledDraft: Schema.NullOr(Schema.Boolean),
    thresholdDraft: Schema.NullOr(Schema.String),
    limitDraft: Schema.NullOr(Schema.String),
    actionError: Schema.String,
    rechargeError: Schema.String,
    showCardElement: Schema.Boolean,
    mountedCardElementId: Schema.NullOr(Schema.String),
    stripeStatus: Schema.String,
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
  init: () => ({
    busyAction: false,
    enabledDraft: null,
    thresholdDraft: null,
    limitDraft: null,
    actionError: "",
    rechargeError: "",
    showCardElement: false,
    mountedCardElementId: null,
    stripeStatus: "",
  }),
  head: () => [Head.title("Billing")],
  update: ($, message) =>
    BillingMessage.match(message, {
      ClickedCheckout: () =>
        $.evolve({ busyAction: true, actionError: "" }).run(
          BillingCheckoutCommand.make({
            params: { tenantId: $.props.tenantId },
          }).pipe(
            Command.match({
              onSuccess: ({ url }) => BillingMessage.RedirectReady({ url }),
              onFailure: (err) =>
                BillingMessage.ActionFailed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      ClickedPortal: () =>
        $.evolve({ busyAction: true, actionError: "" }).run(
          BillingPortalCommand.make({
            params: { tenantId: $.props.tenantId },
          }).pipe(
            Command.match({
              onSuccess: ({ url }) => BillingMessage.RedirectReady({ url }),
              onFailure: (err) =>
                BillingMessage.ActionFailed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      ClickedTopup: () =>
        $.evolve({ busyAction: true, actionError: "" }).run(
          BillingTopupCommand.make({
            params: { tenantId: $.props.tenantId },
          }).pipe(
            Command.match({
              onSuccess: ({ url }) => BillingMessage.RedirectReady({ url }),
              onFailure: (err) =>
                BillingMessage.ActionFailed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      RedirectReady: ({ url }) => {
        if (!url.startsWith("https://")) {
          return $.evolve({
            busyAction: false,
            actionError: "Invalid billing URL.",
          });
        }
        return $.evolve({ busyAction: false, actionError: "" }).run(
          Router.Load.make({ href: url }).pipe(Command.asNoop),
        );
      },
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
        const enabled = $.model.enabledDraft ?? current?.enabled ?? false;
        const threshold = Number(
          $.model.thresholdDraft ?? String(current?.threshold ?? 100),
        );
        const monthlyLimitCents = Math.round(
          Number(
            $.model.limitDraft ??
              String((current?.monthlyLimitCents ?? 10000) / 100),
          ) * 100,
        );
        if (
          !Number.isInteger(threshold) ||
          threshold <= 0 ||
          !Number.isInteger(monthlyLimitCents) ||
          monthlyLimitCents <= 0
        ) {
          return $.evolve({
            rechargeError:
              "Enter positive values for threshold and monthly limit.",
          });
        }
        return $.evolve({ busyAction: true, rechargeError: "" }).run(
          UpdateRechargeCommand.make({
            params: { tenantId: $.props.tenantId },
            payload: { enabled, threshold, monthlyLimitCents },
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
      ToggledCardWidget: () =>
        $.evolve({
          showCardElement: !$.model.showCardElement,
          mountedCardElementId: null,
          actionError: "",
          stripeStatus: !$.model.showCardElement ? "Mounting card element..." : "",
        }),
      StripeMountUpdated: ({ event }) =>
        StripeMountEvent.match(event, {
          Ready: ({ cardElementId }) =>
            $.evolve({
              stripeStatus: "Stripe card element ready.",
              mountedCardElementId: cardElementId,
              actionError: "",
            }),
          Failed: ({ message: err }) =>
            $.evolve({
              stripeStatus: `Stripe error: ${err}`,
              mountedCardElementId: null,
            }),
        }),
      ClickedConfirmPayment: ({ publishableKey, clientSecret, cardElementId }) =>
        $.evolve({ busyAction: true, actionError: "" }).run(
          ConfirmCardPaymentCommand.make({
            publishableKey,
            clientSecret,
            ...(cardElementId !== undefined ? { cardElementId } : {}),
          }).pipe(
            Command.match({
              onSuccess: () => BillingMessage.ConfirmedPayment(),
              onFailure: (err) =>
                BillingMessage.ActionFailed({ message: err.message }),
            }),
          ),
        ),
      ConfirmedPayment: () =>
        $.send(
          ToastProvider,
          toast.success({
            id: "payment-confirmed",
            title: "Payment confirmed.",
            description: "Credits update after payment processing.",
          }),
        ).evolve({
          busyAction: false,
          actionError: "",
          showCardElement: false,
          mountedCardElementId: null,
          stripeStatus: "",
        }),
      ActionFailed: ({ message: error }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "billing-error",
            title: "Billing error",
            description: error,
          }),
        ).evolve({ busyAction: false, actionError: error }),
      RechargeFailed: ({ message: error }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "recharge-error",
            title: "Automatic recharge error",
            description: error,
          }),
        ).evolve({ busyAction: false, rechargeError: error }),
    }),
  view: (h, model) => {
    const caps =
      h.queries.capabilities._tag === "Success"
        ? h.queries.capabilities.value
        : undefined;
    const subStatus =
      h.queries.subscription._tag === "Success"
        ? (h.queries.subscription.value[0]?.status ?? "Free")
        : "Loading...";
    const balance =
      h.queries.credits._tag === "Success"
        ? h.queries.credits.value.balance.toLocaleString()
        : "...";
    const stripeKey =
      h.queries.stripeKey._tag === "Success"
        ? h.queries.stripeKey.value.key
        : null;
    const rechargeValue =
      h.queries.recharge !== undefined && h.queries.recharge._tag === "Success"
        ? h.queries.recharge.value
        : undefined;
    const pendingClientSecret =
      rechargeValue?.status === "requires_action" && rechargeValue.clientSecret
        ? rechargeValue.clientSecret
        : null;

    return h.section.class("space-y-6 px-5 pb-8 md:px-7").children(
      PageHeader(h, {
        eyebrow: "Subscription & payments",
        title: "Billing",
        description: "Manage your plan, credit purchases, recharge rules, and invoices.",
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
      caps?.message
        ? Alert(h).children(
            Icon(h, InfoIcon),
            AlertDescription(h).children(caps.message),
          )
        : undefined,
      AdminGate(
        h,
        {
          allowed: h.props.admin,
          message: "Ask an organization administrator to manage billing.",
        },
        PlanAndPayments(
          h,
          {
            capabilities: caps,
            busy: model.busyAction,
            error: model.actionError,
            cardFormOpen: model.showCardElement,
            onCheckout: BillingMessage.ClickedCheckout(),
            onPortal: BillingMessage.ClickedPortal(),
            onTopup: BillingMessage.ClickedTopup(),
            onToggleCardForm: stripeKey
              ? BillingMessage.ToggledCardWidget()
              : undefined,
          },
          model.showCardElement && stripeKey
            ? StripeCardForm(h, {
                publishableKey: stripeKey,
                clientSecret: pendingClientSecret,
                cardElementId: model.mountedCardElementId,
                status: model.stripeStatus,
                busy: model.busyAction,
                onMountEvent: (event) =>
                  BillingMessage.StripeMountUpdated({ event }),
                onConfirmPayment: BillingMessage.ClickedConfirmPayment,
              })
            : undefined,
        ),
        h.queries.recharge !== undefined
          ? RechargeSettings(h, {
              recharge: h.queries.recharge,
              draft: {
                enabled: model.enabledDraft,
                threshold: model.thresholdDraft,
                monthlyLimit: model.limitDraft,
              },
              topupAvailable: caps?.topupAvailable ?? false,
              stripeKey,
              cardFormOpen: model.showCardElement,
              busy: model.busyAction,
              error: model.rechargeError,
              onSubmit: BillingMessage.SubmittedRecharge(),
              onToggleEnabled: (checked) =>
                BillingMessage.ToggledRechargeEnabled({ checked }),
              onThreshold: (value) => BillingMessage.UpdatedThreshold({ value }),
              onMonthlyLimit: (value) =>
                BillingMessage.UpdatedMonthlyLimit({ value }),
              onConfirmPayment: BillingMessage.ClickedConfirmPayment,
            })
          : undefined,
        h.queries.invoices !== undefined
          ? InvoiceHistory(h, h.queries.invoices)
          : undefined,
      ),
    );
  },
});
