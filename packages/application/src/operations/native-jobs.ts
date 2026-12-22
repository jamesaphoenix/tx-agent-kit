import { Metering } from "@tx-agent-kit/credits";
import {
  BudgetRequestSchema,
  JobBudgetSchema,
  MeteredActionPublicSchema,
} from "@tx-agent-kit/credits/api";
import { NativeJobs } from "@tx-agent-kit/native-jobs";
import {
  NativeJobListQuery,
  NativeJobSchema,
  RequestNativeJob,
} from "@tx-agent-kit/native-jobs/api";
import { Outbox } from "@tx-agent-kit/outbox";
import {
  EventDeliveryListQuery,
  EventDeliveryPublicSchema,
} from "@tx-agent-kit/outbox/api";
import {
  attempt,
  failure,
  nativeEventId,
  nativeResumeEventId,
} from "@tx-agent-kit/runtime";
import { Effect, Layer, Schema } from "effect";
import { inTenant, withTenantLayer } from "../context";
import { NativeTenantServices, meteringLayer } from "../layers";
import { loadNativeDispatchScoped, pushNativeEvent } from "../native-jobs";
import { op } from "../operation";
import { pricingPolicy } from "../pricing";
import {
  Ok,
  Resource,
  signedIn,
  Tenant,
  TenantList,
  toListQueryInput,
} from "./shared";

const NativeDeliveryServices = Layer.mergeAll(NativeJobs.Live, Outbox.Live);

export const nativeJobsOperations = [
  op(
    "nativeBudget",
    "native budget",
    "GET",
    "/api/organizations/:tenantId/native-jobs/:id/budget",
    Resource,
    Schema.Struct({
      budget: JobBudgetSchema,
      actions: Schema.Array(MeteredActionPublicSchema),
      requests: Schema.Array(BudgetRequestSchema),
    }),
    (c, i) =>
      withTenantLayer(c.env, i.tenantId, meteringLayer, () =>
        Effect.gen(function* () {
          const meteringService = yield* Metering;
          const budget = yield* meteringService.get(i.id);
          const actions = yield* meteringService.publicActions(i.id);
          const requests = yield* meteringService.requests(i.id);
          return { budget, actions, requests };
        }),
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
    },
  ),
  op(
    "approveNativeBudget",
    "native approve",
    "POST",
    "/api/organizations/:tenantId/native-jobs/:id/budget/approve",
    Schema.Struct({
      ...Resource.fields,
      requestId: Schema.String,
      expectedRevision: Schema.Int,
      newBudgetCredits: Schema.Int,
    }),
    JobBudgetSchema,
    signedIn((c, i) =>
      withTenantLayer(c.env, i.tenantId, NativeTenantServices, (placement) =>
        Effect.gen(function* () {
          const meteringService = yield* Metering;
          const nativeJobs = yield* NativeJobs;
          const budget = yield* meteringService.approve(
            i.id,
            i.requestId,
            i.expectedRevision,
            i.newBudgetCredits,
            c.actor.userId,
          );
          const job = yield* nativeJobs.resume(i.id, i.requestId);
          if (job.status === "ready") {
            const eventId = yield* attempt(() =>
              nativeResumeEventId(i.id, i.requestId, i.tenantId),
            );
            yield* pushNativeEvent(c.env, {
              tenantId: i.tenantId,
              databaseId: placement.databaseId,
              eventId,
            });
          }
          return budget;
        }),
      )),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      admin: true,
    },
  ),
  op(
    "rejectNativeBudget",
    "native reject",
    "POST",
    "/api/organizations/:tenantId/native-jobs/:id/budget/reject",
    Schema.Struct({
      ...Resource.fields,
      requestId: Schema.String,
      expectedRevision: Schema.Int,
    }),
    BudgetRequestSchema,
    signedIn((c, i) =>
      withTenantLayer(c.env, i.tenantId, NativeTenantServices, () =>
        Effect.gen(function* () {
          const meteringService = yield* Metering;
          const nativeJobs = yield* NativeJobs;
          const request = yield* meteringService.reject(
            i.id,
            i.requestId,
            i.expectedRevision,
            c.actor.userId,
          );
          yield* nativeJobs.cancel(i.id);
          return request;
        }),
      )),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
    },
  ),
  op(
    "reconcileNativeUsage",
    "native reconcile",
    "POST",
    "/api/organizations/:tenantId/native-jobs/:id/budget/reconcile",
    Schema.Struct({
      ...Resource.fields,
      actionId: Schema.String,
      actualCredits: Schema.Int,
      evidence: Schema.String,
    }),
    JobBudgetSchema,
    signedIn((c, i) =>
      withTenantLayer(c.env, i.tenantId, NativeTenantServices, (placement) =>
        Effect.gen(function* () {
          const meteringService = yield* Metering;
          const nativeJobs = yield* NativeJobs;
          yield* meteringService.reconcile(
            i.id,
            i.actionId,
            i.actualCredits,
            i.evidence,
            c.actor.userId,
          );
          const job = yield* nativeJobs.get(i.id);
          if (["failed", "cancelled", "succeeded"].includes(job.status))
            return yield* meteringService.close(i.id);
          const budget = yield* meteringService.get(i.id);
          if (budget.status === "active") {
            yield* nativeJobs.resume(i.id, `reconcile:${i.actionId}`);
            const eventId = yield* attempt(() =>
              nativeResumeEventId(i.id, `reconcile:${i.actionId}`, i.tenantId),
            );
            yield* pushNativeEvent(c.env, {
              tenantId: i.tenantId,
              databaseId: placement.databaseId,
              eventId,
            });
          }
          return budget;
        }),
      )),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
    },
  ),
  op(
    "nativeDeliveries",
    "native deliveries",
    "GET",
    "/api/organizations/:tenantId/native-deliveries",
    TenantList,
    Schema.Array(EventDeliveryPublicSchema),
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Outbox.use((s) =>
          toListQueryInput(i, EventDeliveryListQuery).pipe(
            Effect.flatMap((query) => s.deliveriesPage(query)),
            Effect.map((page) => [...page.items]),
          ),
        ),
        Outbox.Live,
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      admin: true,
    },
  ),
  op(
    "replayNativeDelivery",
    "native replay",
    "POST",
    "/api/organizations/:tenantId/native-deliveries/:id/replay",
    Resource,
    Ok,
    (c, i) =>
      withTenantLayer(c.env, i.tenantId, NativeDeliveryServices, (placement) =>
        Effect.gen(function* () {
          if (c.env.TEMPORAL_ENABLED !== "true")
            return yield* failure(
                "unavailable",
                "Enable Temporal before replaying deliveries",
              );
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
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
    },
  ),
  op(
    "requestNativeJob",
    "native request",
    "POST",
    "/api/organizations/:tenantId/native-jobs",
    Tenant.pipe(Schema.fieldsAssign(RequestNativeJob.fields)),
    NativeJobSchema,
    (c, i) =>
      Effect.gen(function* () {
        if (c.env.TEMPORAL_ENABLED !== "true")
          return yield* failure("unavailable", "Run pnpm run setup to enable Temporal");
        if (i.billing && !pricingPolicy(i.billing.pricingPolicyId))
          return yield* failure("invalid", "Unknown native pricing policy");
        return yield* withTenantLayer(
          c.env,
          i.tenantId,
          NativeJobs.Live,
          (placement) =>
            Effect.gen(function* () {
              const nativeJobs = yield* NativeJobs;
              const row = yield* nativeJobs.request(i);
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
    {
      effects: {
        readOnly: false,
        billable: true,
        destructive: false,
        idempotent: false,
      },
      admin: true,
    },
  ),
  op(
    "getNativeJob",
    "native status",
    "GET",
    "/api/organizations/:tenantId/native-jobs/:id",
    Resource,
    NativeJobSchema,
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        NativeJobs.use((s) => s.get(i.id)),
        NativeJobs.Live,
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
    },
  ),
  op(
    "listNativeJobs",
    "native list",
    "GET",
    "/api/organizations/:tenantId/native-jobs",
    TenantList,
    Schema.Array(NativeJobSchema),
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        NativeJobs.use((s) =>
          toListQueryInput(i, NativeJobListQuery).pipe(
            Effect.flatMap((query) => s.listPage(query)),
            Effect.map((page) => [...page.items]),
          ),
        ),
        NativeJobs.Live,
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
    },
  ),
  op(
    "cancelNativeJob",
    "native cancel",
    "POST",
    "/api/organizations/:tenantId/native-jobs/:id/cancel",
    Resource,
    NativeJobSchema,
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        NativeJobs.use((s) => s.cancel(i.id)),
        NativeJobs.Live,
      ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
    },
  ),
];
