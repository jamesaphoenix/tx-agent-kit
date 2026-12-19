import { Schema } from "effect";
import { Command, Head, Mount, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/app/command-form";
import { AdminGate } from "@/components/app/page-shell";
import { QueryView } from "@/components/app/query-view";
import { PageHeader, SectionCard, StatCard } from "@/components/app/section-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ToastProvider, toast } from "@/components/ui/sonner";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatErrorMessage } from "@/lib/errors";
import { Icon } from "@/lib/icon";
import { CreditCardIcon, InfoIcon, PieChartIcon } from "@/lib/icons";
import {
  ConfirmCardPaymentCommand,
  StripeMount,
  StripeMountEvent,
} from "@/lib/stripe-mount";
import {
  BillingCapabilitiesQuery,
  BillingCheckoutCommand,
  BillingHistoryQuery,
  BillingQuery,
  BillingPortalCommand,
  BillingRechargeQuery,
  BillingTopupCommand,
  CreditsQuery,
  StripePublicKeyQuery,
  UpdateRechargeCommand,
} from "@/queries";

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
        SectionCard(
          h,
          {
            title: "Plan and payments",
            description:
              "Change your plan, manage payment details, or purchase credit top-ups.",
          },
          h.div.class("flex flex-wrap gap-3").children(
            Button(h, {
              props: {
                disabled: !caps?.checkoutAvailable || model.busyAction,
              },
              onPress: BillingMessage.ClickedCheckout(),
            }).children("Choose a plan"),
            Button(h, {
              variant: "outline",
              props: {
                disabled: !caps?.portalAvailable || model.busyAction,
              },
              onPress: BillingMessage.ClickedPortal(),
            }).children("Manage subscription"),
            Button(h, {
              variant: "outline",
              props: {
                disabled: !caps?.topupAvailable || model.busyAction,
              },
              onPress: BillingMessage.ClickedTopup(),
            }).children("Buy credits"),
            stripeKey
              ? Button(h, {
                  variant: "secondary",
                  onPress: BillingMessage.ToggledCardWidget(),
                }).children(
                  model.showCardElement
                    ? "Hide card confirmation"
                    : "Mount Stripe card element",
                )
              : undefined,
          ),
          model.actionError
            ? Alert(h, { variant: "destructive" })
                .attr("data-slot", "billing-action-error")
                .children(AlertDescription(h).children(model.actionError))
            : undefined,
          model.showCardElement && stripeKey
            ? h.form
                .class("mt-4 space-y-3")
                .attr("data-slot", "stripe-card-form")
                .on(
                  "submit",
                  () =>
                    pendingClientSecret !== null &&
                    model.mountedCardElementId !== null
                      ? BillingMessage.ClickedConfirmPayment({
                          publishableKey: stripeKey,
                          clientSecret: pendingClientSecret,
                          cardElementId: model.mountedCardElementId,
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
                        publishableKey: stripeKey,
                        ...(pendingClientSecret !== null
                          ? { clientSecret: pendingClientSecret }
                          : {}),
                      }).pipe(
                        Mount.map((event) =>
                          BillingMessage.StripeMountUpdated({ event }),
                        ),
                      ),
                    ),
                  model.stripeStatus
                    ? h.p
                        .class("text-xs text-muted-foreground")
                        .children(model.stripeStatus)
                    : undefined,
                  Button(h, {
                    props: {
                      type: "submit",
                      disabled:
                        model.busyAction ||
                        model.mountedCardElementId === null ||
                        pendingClientSecret === null,
                    },
                  }).children(
                    model.busyAction ? "Confirming..." : "Confirm payment",
                  ),
                )
            : undefined,
        ),
        h.queries.recharge !== undefined
          ? SectionCard(
              h,
              {
                title: "Automatic credit recharge",
                description:
                  "Add credits using your saved payment method when your balance runs low.",
              },
              QueryView(h, h.queries.recharge, {
                render: (pref) => {
                  const enabled = model.enabledDraft ?? pref.enabled;
                  const threshold = model.thresholdDraft ?? String(pref.threshold);
                  const limit =
                    model.limitDraft ?? String(pref.monthlyLimitCents / 100);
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
                            "Update your payment method in the billing portal before another automatic charge.",
                          ),
                        )
                      : undefined,
                    !model.showCardElement &&
                      pref.status === "requires_action" &&
                      pref.clientSecret &&
                      stripeKey
                      ? Button(h, {
                          props: { disabled: model.busyAction },
                          onPress: BillingMessage.ClickedConfirmPayment({
                            publishableKey: stripeKey,
                            clientSecret: pref.clientSecret,
                          }),
                        }).children("Confirm payment")
                      : undefined,
                    CommandFormView(
                      h,
                      {
                        submitting: model.busyAction,
                        submitLabel: "Save recharge settings",
                        submitDisabled: !caps?.topupAvailable,
                        error: model.rechargeError,
                        onSubmit: BillingMessage.SubmittedRecharge(),
                      },
                      Field(h, { orientation: "horizontal" }).children(
                        Switch(h, {
                          props: {
                            checked: enabled,
                            disabled: !caps?.topupAvailable,
                          },
                          onToggle: ({ checked }) =>
                            BillingMessage.ToggledRechargeEnabled({ checked }),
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
                              disabled: model.busyAction,
                            },
                            onUpdate: ({ value }) =>
                              BillingMessage.UpdatedThreshold({ value }),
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
                            props: { value: limit, disabled: model.busyAction },
                            onUpdate: ({ value }) =>
                              BillingMessage.UpdatedMonthlyLimit({ value }),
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
            )
          : undefined,
        h.queries.invoices !== undefined
          ? SectionCard(
              h,
              {
                title: "Invoice history",
                description: "Past invoices for this organization.",
              },
              QueryView(h, h.queries.invoices, {
                isEmpty: (rows) => rows.length === 0,
                emptyTitle: "No invoices yet",
                emptyDescription:
                  "Invoices will appear after your first payment.",
                render: (rows) =>
                  Table(h).children(
                    TableHeader(h).children(
                      TableRow(h).children(
                        TableHead(h).children("Date"),
                        TableHead(h).children("Amount"),
                        TableHead(h).children("Status"),
                        TableHead(h).children("Invoice"),
                      ),
                    ),
                    TableBody(h).children(
                      rows.map((inv) =>
                        TableRow(h)
                          .key(inv.id)
                          .children(
                            TableCell(h).children(
                              new Date(inv.createdAt).toLocaleDateString(),
                            ),
                            TableCell(h).children(
                              `${(inv.amount / 100).toFixed(2)} ${inv.currency.toUpperCase()}`,
                            ),
                            TableCell(h, { class: "capitalize" }).children(
                              inv.status ?? "unknown",
                            ),
                            TableCell(h).children(
                              inv.url
                                ? h.a
                                    .class("text-primary underline")
                                    .attrs({
                                      href: inv.url,
                                      target: "_blank",
                                      rel: "noreferrer",
                                    })
                                    .children("View invoice")
                                : "-",
                            ),
                          ),
                      ),
                    ),
                  ),
              }),
            )
          : undefined,
      ),
    );
  },
});
