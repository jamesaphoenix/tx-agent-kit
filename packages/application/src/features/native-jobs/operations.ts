import { Metering } from "@domains/credits";
import { NativeJobs } from "@domains/native-jobs";
import { NativeJobListQuery } from "@domains/native-jobs/api";
import { Outbox } from "@domains/outbox";
import { EventDeliveryListQuery } from "@domains/outbox/api";
import { failure, type DomainError } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { inTenant, withTenantLayer, type ApplicationContext } from "../../platform/context";
import { meteringLayer, NativeTenantServices } from "../../platform/layers";
import { approveNativeBudget, reconcileNativeUsage, rejectNativeBudget } from "../../workflows/metered-jobs";
import {
  NativeDispatchServices,
  loadNativeDispatchScoped,
} from "../../workflows/native-jobs";
import { implement } from "../../platform/operation";
import { signedIn } from "../../platform/access";
import { listItems } from "../../platform/list";
import { pricingPolicy } from "../../workflows/pricing";
import * as contract from "./contract";

const nativeJobs = <A>(
  c: ApplicationContext,
  i: { readonly tenantId: string },
  fn: (s: typeof NativeJobs.Service) => Effect.Effect<A, DomainError>,
) => inTenant(c.env, i.tenantId, NativeJobs.use(fn), NativeJobs.Live);

export const nativeOperations = {
  nativeBudget: implement(contract.nativeBudget, (c, i) =>
    withTenantLayer(c.env, i.tenantId, meteringLayer, () =>
      Effect.gen(function* () {
        const metering = yield* Metering;
        const budget = yield* metering.get(i.id);
        const actions = yield* metering.publicActions(i.id);
        const requests = yield* metering.requests(i.id);
        return { budget, actions, requests };
      }),
    ),
  ),
  approveNativeBudget: implement(
    contract.approveNativeBudget,
    signedIn((c, { id: jobId, ...i }) =>
      withTenantLayer(c.env, i.tenantId, NativeTenantServices, () =>
        approveNativeBudget({ ...i, jobId, actorId: c.actor.userId }),
      ),
    ),
  ),
  rejectNativeBudget: implement(
    contract.rejectNativeBudget,
    signedIn((c, i) =>
      withTenantLayer(c.env, i.tenantId, NativeTenantServices, () =>
        rejectNativeBudget({
          jobId: i.id,
          requestId: i.requestId,
          expectedRevision: i.expectedRevision,
          actorId: c.actor.userId,
        }),
      ),
    ),
  ),
  reconcileNativeUsage: implement(
    contract.reconcileNativeUsage,
    signedIn((c, { id: jobId, ...i }) =>
      withTenantLayer(c.env, i.tenantId, NativeTenantServices, () =>
        reconcileNativeUsage({ ...i, jobId, actorId: c.actor.userId }),
      ),
    ),
  ),
  nativeDeliveries: implement(contract.nativeDeliveries, (c, i) =>
    inTenant(
      c.env,
      i.tenantId,
      Outbox.use((s) => listItems(i, EventDeliveryListQuery, s.deliveriesPage)),
      Outbox.Live,
    ),
  ),
  replayNativeDelivery: implement(contract.replayNativeDelivery, (c, i) =>
    withTenantLayer(c.env, i.tenantId, NativeDispatchServices, (placement) =>
      Effect.gen(function* () {
        if (c.env.TEMPORAL_ENABLED !== "true")
          return yield* failure("unavailable", "Enable Temporal before replaying deliveries");
        yield* loadNativeDispatchScoped(
          {
            tenantId: i.tenantId,
            eventId: i.id,
            databaseId: placement.databaseId,
          },
          placement,
        );
        return yield* Outbox.use((s) => s.replay(i.id));
      }),
    ),
  ),
  requestNativeJob: implement(contract.requestNativeJob, (c, i) =>
    Effect.gen(function* () {
      if (c.env.TEMPORAL_ENABLED !== "true")
        return yield* failure("unavailable", "Run pnpm run setup to enable Temporal");
      if (i.billing && !pricingPolicy(i.billing.pricingPolicyId))
        return yield* failure("invalid", "Unknown native pricing policy");
      return yield* nativeJobs(c, i, (s) => s.request(i));
    }),
  ),
  getNativeJob: implement(contract.getNativeJob, (c, i) => nativeJobs(c, i, (s) => s.get(i.id))),
  listNativeJobs: implement(contract.listNativeJobs, (c, i) =>
    nativeJobs(c, i, (s) => listItems(i, NativeJobListQuery, s.listPage)),
  ),
  cancelNativeJob: implement(contract.cancelNativeJob, (c, i) => nativeJobs(c, i, (s) => s.cancel(i.id))),
};
