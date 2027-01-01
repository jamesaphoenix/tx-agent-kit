import { attempt, failure, type DomainError } from "@tx-agent-kit/runtime";
import { Context, Effect, Layer } from "effect";
import Stripe from "stripe";

export const stripeClient = (secret: string) =>
  new Stripe(secret, { httpClient: Stripe.createFetchHttpClient() });

export const constructStripeWebhookEvent = (params: {
  readonly secretKey: string;
  readonly webhookSecret: string;
  readonly body: string;
  readonly signature: string;
}) =>
  stripeClient(params.secretKey).webhooks.constructEventAsync(
    params.body,
    params.signature,
    params.webhookSecret,
    undefined,
    Stripe.createSubtleCryptoProvider(),
  );

// The Stripe fields Billing and recharge read. Kept narrow on purpose so a test
// double supplies exactly these fields, and the live SDK objects still conform.
type BillingPrice = Pick<Stripe.Price, "active" | "unit_amount" | "recurring" | "currency">;
type BillingCustomer =
  | (Pick<Stripe.Customer, "id" | "deleted"> & {
      readonly invoice_settings: Pick<Stripe.Customer.InvoiceSettings, "default_payment_method">;
    })
  | Pick<Stripe.DeletedCustomer, "id" | "deleted">;
export type BillingPaymentIntent = Pick<
  Stripe.PaymentIntent,
  "id" | "status" | "amount_received" | "metadata" | "client_secret"
> & {
  readonly last_payment_error?: Pick<
    Stripe.PaymentIntent.LastPaymentError,
    "code"
  > | null;
};
type BillingInvoice = Pick<
  Stripe.Invoice,
  "id" | "status" | "amount_paid" | "currency" | "hosted_invoice_url" | "created"
>;

/** What we write on a payment that buys credits. `kind` is for people who look at it in Stripe. */
export const topupMetadata = (tenantId: string, credits: number) => ({
  kind: "credits",
  tenantId,
  credits: String(credits),
});

/**
 * Whether a payment bought credits. A refund or dispute only names the payment, and Stripe
 * no longer says which invoice it paid, so this is how we tell it from a subscription.
 */
export const isTopup = (metadata: Stripe.Metadata | null) =>
  metadata?.credits !== undefined;

/** Provider capabilities used by Billing and recharge workflows. Ordinary tests replace this Layer. */
export class StripePayments extends Context.Service<
  StripePayments,
  {
    readonly price: (id: string) => Effect.Effect<BillingPrice, DomainError>;
    readonly customer: (id: string) => Effect.Effect<BillingCustomer, DomainError>;
    /** What Checkout saved last. Checkout never makes it the customer's default. */
    readonly savedPaymentMethod: (
      customerId: string,
    ) => Effect.Effect<string | undefined, DomainError>;
    readonly intent: (
      id: string,
    ) => Effect.Effect<BillingPaymentIntent, DomainError>;
    /** Make a payment without charging it, so its ID can be saved first. */
    readonly createIntent: (
      input: Stripe.PaymentIntentCreateParams,
      key: string,
    ) => Effect.Effect<BillingPaymentIntent, DomainError>;
    /** Charge the saved card while the customer is away. Stripe charges one payment at most once. */
    readonly confirmIntent: (
      id: string,
    ) => Effect.Effect<BillingPaymentIntent, DomainError>;
    /** Stripe never charges a cancelled payment, not even when an earlier request arrives late. */
    readonly cancelIntent: (
      id: string,
    ) => Effect.Effect<BillingPaymentIntent, DomainError>;
    readonly createCustomer: (
      input: Stripe.CustomerCreateParams,
      key: string,
    ) => Effect.Effect<Pick<Stripe.Customer, "id">, DomainError>;
    readonly createPortalSession: (
      input: Stripe.BillingPortal.SessionCreateParams,
    ) => Effect.Effect<Pick<Stripe.BillingPortal.Session, "url">, DomainError>;
    readonly createCheckoutSession: (
      input: Stripe.Checkout.SessionCreateParams,
    ) => Effect.Effect<Pick<Stripe.Checkout.Session, "url">, DomainError>;
    /** Every invoice of one customer, newest first. */
    readonly listInvoices: (
      customer: string,
    ) => Effect.Effect<ReadonlyArray<BillingInvoice>, DomainError>;
  }
>()("@domains/billing/payments/StripePayments") {}

export const stripePaymentsLayer = (secret?: string) => {
  const client = secret ? stripeClient(secret) : undefined;
  const call = <A>(operation: (stripe: Stripe) => PromiseLike<A>) =>
    client
      ? attempt(() => operation(client))
      : Effect.fail(failure("unavailable", "Billing is not configured."));
  return Layer.succeed(StripePayments, {
    price: (id) => call((stripe) => stripe.prices.retrieve(id)),
    customer: (id) => call((stripe) => stripe.customers.retrieve(id)),
    savedPaymentMethod: (customerId) =>
      call((stripe) =>
        stripe.customers.listPaymentMethods(customerId, { limit: 1 }),
        // Stripe lists the newest first.
      ).pipe(Effect.map((methods) => methods.data[0]?.id)),
    intent: (id) => call((stripe) => stripe.paymentIntents.retrieve(id)),
    createIntent: (input, key) =>
      call((stripe) =>
        stripe.paymentIntents.create(input, { idempotencyKey: key }),
      ),
    confirmIntent: (id) =>
      call((stripe) => stripe.paymentIntents.confirm(id, { off_session: true })),
    cancelIntent: (id) => call((stripe) => stripe.paymentIntents.cancel(id)),
    createCustomer: (input, key) =>
      call((stripe) => stripe.customers.create(input, { idempotencyKey: key })),
    createPortalSession: (input) =>
      call((stripe) => stripe.billingPortal.sessions.create(input)),
    createCheckoutSession: (input) =>
      call((stripe) => stripe.checkout.sessions.create(input)),
    // The SDK reads page after page. It stops at 10,000, which no customer gets near.
    listInvoices: (customer) =>
      call((stripe) =>
        stripe.invoices
          .list({ customer, limit: 100 })
          .autoPagingToArray({ limit: 10_000 }),
      ),
  });
};
