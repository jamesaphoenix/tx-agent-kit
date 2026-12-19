import { attempt, failure, type DomainError } from "@tx-agent-kit/runtime";
import { Context, Effect, Layer } from "effect";
import Stripe from "stripe";

export const stripeClient = (secret: string) =>
  new Stripe(secret, { httpClient: Stripe.createFetchHttpClient() });

/** Provider capabilities used by Billing and recharge workflows. Ordinary tests replace this Layer. */
export class StripePayments extends Context.Service<
  StripePayments,
  {
    readonly price: (id: string) => Effect.Effect<Stripe.Price, DomainError>;
    readonly customer: (
      id: string,
    ) => Effect.Effect<Stripe.Customer | Stripe.DeletedCustomer, DomainError>;
    readonly intent: (
      id: string,
    ) => Effect.Effect<Stripe.PaymentIntent, DomainError>;
    readonly charge: (
      input: Stripe.PaymentIntentCreateParams,
      key: string,
    ) => Effect.Effect<Stripe.PaymentIntent, DomainError>;
    readonly createCustomer: (
      input: Stripe.CustomerCreateParams,
      key: string,
    ) => Effect.Effect<Stripe.Customer, DomainError>;
    readonly createPortalSession: (
      input: Stripe.BillingPortal.SessionCreateParams,
    ) => Effect.Effect<Stripe.BillingPortal.Session, DomainError>;
    readonly createCheckoutSession: (
      input: Stripe.Checkout.SessionCreateParams,
    ) => Effect.Effect<Stripe.Checkout.Session, DomainError>;
    readonly listInvoices: (
      input: Stripe.InvoiceListParams,
    ) => Effect.Effect<ReadonlyArray<Stripe.Invoice>, DomainError>;
  }
>()("@tx-agent-kit/billing/payments/StripePayments") {}

export const stripePaymentsLayer = (secret?: string) => {
  const client = secret ? stripeClient(secret) : undefined;
  const call = <A>(operation: (stripe: Stripe) => PromiseLike<A>) =>
    client
      ? attempt(() => operation(client))
      : Effect.fail(failure("unavailable", "Billing is not configured."));
  return Layer.succeed(StripePayments, {
    price: (id) => call((stripe) => stripe.prices.retrieve(id)),
    customer: (id) => call((stripe) => stripe.customers.retrieve(id)),
    intent: (id) => call((stripe) => stripe.paymentIntents.retrieve(id)),
    charge: (input, key) =>
      call((stripe) =>
        stripe.paymentIntents.create(input, { idempotencyKey: key }),
      ),
    createCustomer: (input, key) =>
      call((stripe) => stripe.customers.create(input, { idempotencyKey: key })),
    createPortalSession: (input) =>
      call((stripe) => stripe.billingPortal.sessions.create(input)),
    createCheckoutSession: (input) =>
      call((stripe) => stripe.checkout.sessions.create(input)),
    listInvoices: (input) =>
      call((stripe) => stripe.invoices.list(input)).pipe(
        Effect.map((response) => response.data),
      ),
  });
};
