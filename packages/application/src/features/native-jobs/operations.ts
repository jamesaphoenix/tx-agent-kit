import { Metering } from "@tx-agent-kit/credits";
import { NativeJobs } from "@tx-agent-kit/native-jobs";
import { NativeJobListQuery } from "@tx-agent-kit/native-jobs/api";
import { Outbox } from "@tx-agent-kit/outbox";
import { EventDeliveryListQuery } from "@tx-agent-kit/outbox/api";
import { attempt, failure, nativeEventId, type DomainError } from "@tx-agent-kit/runtime";
import { Effect, Layer } from "effect";
import { inTenant, withTenantLayer, type ApplicationContext } from "../../platform/context";
import { meteringLayer, NativeTenantServices } from "../../platform/layers";
import { approveNativeBudget, reconcileNativeUsage, rejectNativeBudget } from "../../workflows/metered-jobs";
import { loadNativeDispatchScoped, pushNativeEvent } from "../../workflows/native-jobs";
import { implement } from "../../platform/operation";
import { signedIn } from "../../platform/access";
import { listItems } from "../../platform/list";
import { pricingPolicy } from "../../workflows/pricing";
import * as contract from "./contract";

const NativeDeliveryServices = Layer.mergeAll(NativeJobs.Live, Outbox.Live);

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
      withTenantLayer(c.env, i.tenantId, NativeTenantServices, (placement) =>
        Effect.gen(function* () {
          const { budget, resumeEventId } = yield* approveNativeBudget({
            ...i,
            jobId,
            actorId: c.actor.userId,
          });
          if (resumeEventId)
            yield* pushNativeEvent(c.env, {
              tenantId: i.tenantId,
              databaseId: placement.databaseId,
              eventId: resumeEventId,
            });
          return budget;
        }),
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
      withTenantLayer(c.env, i.tenantId, NativeTenantServices, (placement) =>
        Effect.gen(function* () {
          const { budget, resumeEventId } = yield* reconcileNativeUsage({
            ...i,
            jobId,
            actorId: c.actor.userId,
          });
          if (resumeEventId)
            yield* pushNativeEvent(c.env, {
              tenantId: i.tenantId,
              databaseId: placement.databaseId,
              eventId: resumeEventId,
            });
          return budget;
        }),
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
    withTenantLayer(c.env, i.tenantId, NativeDeliveryServices, (placement) =>
      Effect.gen(function* () {
        if (c.env.TEMPORAL_ENABLED !== "true")
          return yield* failure("unavailable", "Enable Temporal before replaying deliveries");
        const message = {
          tenantId: i.tenantId,
          eventId: i.id,
          databaseId: placement.databaseId,
        };
        yield* loadNativeDispatchScoped(message, placement);
        const outbox = yield* Outbox;
        yield* outbox.replay(i.id);
        yield* pushNativeEvent(c.env, message);
        return { ok: true };
      }),
    ),
  ),
  requestNativeJob: implement(contract.requestNativeJob, (c, i) =>
    Effect.gen(function* () {
      if (c.env.TEMPORAL_ENABLED !== "true")
        return yield* failure("unavailable", "Run pnpm run setup to enable Temporal");
      if (i.billing && !pricingPolicy(i.billing.pricingPolicyId))
        return yield* failure("invalid", "Unknown native pricing policy");
      return yield* withTenantLayer(c.env, i.tenantId, NativeJobs.Live, (placement) =>
        Effect.gen(function* () {
          const jobs = yield* NativeJobs;
          const row = yield* jobs.request(i);
          yield* attempt(() =>
            c.env.JOBS.send({
              tenantId: i.tenantId,
              databaseId: placement.databaseId,
              eventId: nativeEventId("created", i.tenantId, row.id),
            }),
          ).pipe(Effect.catchTag("DomainError", () => Effect.succeed(null)));
          return row;
        }),
      );
    }),
  ),
  getNativeJob: implement(contract.getNativeJob, (c, i) => nativeJobs(c, i, (s) => s.get(i.id))),
  listNativeJobs: implement(contract.listNativeJobs, (c, i) =>
    nativeJobs(c, i, (s) => listItems(i, NativeJobListQuery, s.listPage)),
  ),
  cancelNativeJob: implement(contract.cancelNativeJob, (c, i) => nativeJobs(c, i, (s) => s.cancel(i.id))),
};
