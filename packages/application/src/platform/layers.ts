import { Audit } from "@domains/audit";
import {
  Billing,
  BillingConfiguration,
  StripePayments,
  stripePaymentsLayer,
} from "@domains/billing";
import { Credits, Metering } from "@domains/credits";
import { Email } from "@domains/email";
import { FeatureBoard } from "@domains/feature-board";
import { NativeJobs } from "@domains/native-jobs";
import { Outbox } from "@domains/outbox";
import {
  Database,
  dbLayer,
  type DatabaseBinding,
  type EdgeEnv,
} from "@tx-agent-kit/runtime";
import { Layer } from "effect";

export const TenantServices = Layer.mergeAll(
  Credits.Live,
  FeatureBoard.Live,
  Outbox.Live,
  Audit.Live,
  Email.Live,
);

export const meteringLayer = Metering.Live.pipe(
  Layer.provideMerge(Credits.Live),
);

export const NativeTenantServices = Layer.mergeAll(
  NativeJobs.Live,
  Outbox.Live,
  meteringLayer,
);

/** Construct a fresh invocation scope: an actor or tenant must never be memoized across invocations. */
export const makeApplicationLayer = <R>(
  services: Layer.Layer<R, never, Database>,
  control: DatabaseBinding,
  tenant: DatabaseBinding,
  tenantId: string,
) =>
  Layer.fresh(services.pipe(Layer.provide(dbLayer(control, tenant, tenantId))));

export const billingLayer = (
  env: EdgeEnv,
  payments: Layer.Layer<StripePayments> = stripePaymentsLayer(
    env.STRIPE_SECRET_KEY,
  ),
) =>
  Billing.Live.pipe(
    Layer.provide(Layer.succeed(BillingConfiguration, env)),
    Layer.provide(payments),
  );
