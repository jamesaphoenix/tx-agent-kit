import { Credits, Metering, jobHoldsCredits } from "@domains/credits";
import {
  NativeJobs,
  unsettledJobRows,
  type NativeJobRow,
} from "@domains/native-jobs";
import { Outbox, type OutboxEvent } from "@domains/outbox";
import {
  captureServerException,
  failure,
  type DatabaseBinding,
  type DatabaseEnv,
  type DomainError,
  type EdgeEnv,
  type NativeMessage,
} from "@tx-agent-kit/runtime";
import type { TenantPlacement } from "@domains/tenancy";
import { Effect, Layer } from "effect";
import { inTenant, withTenantLayer } from "../platform/context";
import { NativeTenantServices } from "../platform/layers";
import { pricingPolicy } from "./pricing";

/** Job events that Temporal acts on. */
export const temporalEvents: readonly string[] = [
  "native.requested",
  "native.resumed",
  "native.cancelled",
];

/** A native job with the event about it. */
export interface NativeDispatch {
  readonly event: Pick<OutboxEvent, "id" | "type" | "traceContext">;
  readonly job: NativeJobRow;
  readonly databaseId: string;
}

export const NativeDispatchServices = Layer.mergeAll(
  NativeJobs.Live,
  Outbox.Live,
);

export const nativeJob = <A>(
  env: DatabaseEnv,
  tenantId: string,
  action: (
    service: typeof NativeJobs.Service,
  ) => Effect.Effect<A, DomainError>,
) => inTenant(env, tenantId, NativeJobs.use(action), NativeJobs.Live);

/** Scoped native dispatch loader reusing the caller's already-resolved tenant layer. */
export function loadNativeDispatchScoped(
  message: NativeMessage,
  placement: TenantPlacement,
): Effect.Effect<NativeDispatch, DomainError, NativeJobs | Outbox> {
  return Effect.gen(function* () {
    if (placement.databaseId !== message.databaseId)
      return yield* failure("conflict", "Stale native job placement");
    const outbox = yield* Outbox;
    const nativeJobs = yield* NativeJobs;
    const [event] = yield* outbox.get(message.eventId);
    if (
      !event ||
      !temporalEvents.includes(event.type) ||
      typeof event.payload.jobId !== "string"
    )
      return yield* failure("invalid", "Missing or unsupported native event");
    const job = yield* nativeJobs.get(event.payload.jobId);
    if (event.type === "native.cancelled" && job.status !== "cancelled")
      return yield* failure("invalid", "Native event does not match durable job state");
    return { event, job, databaseId: placement.databaseId };
  });
}

export function loadNativeDispatch(env: DatabaseEnv, message: NativeMessage) {
  return withTenantLayer(
    env,
    message.tenantId,
    NativeDispatchServices,
    (placement) => loadNativeDispatchScoped(message, placement),
  );
}

/** Reserves a requested job's credits, or opens its metered budget, and makes it ready for Temporal. */
export function prepareNativeJob(
  env: EdgeEnv,
  tenantId: string,
  jobId: string,
) {
  return withTenantLayer(env, tenantId, NativeTenantServices, () =>
    Effect.gen(function* () {
      const nativeJobs = yield* NativeJobs;
      const credits = yield* Credits;
      const meteringService = yield* Metering;

      const job = yield* nativeJobs.get(jobId);
      if (job.status !== "requested") return job;
      if (env.TEMPORAL_ENABLED !== "true")
        return yield* nativeJobs.cancel(jobId);
      const remaining = job.deadlineAt - Date.now();
      if (remaining <= 0) return yield* nativeJobs.expire(jobId);

      const funded = yield* (
        job.billingMode === "metered"
          ? Effect.gen(function* () {
              const policy = job.pricingPolicyId
                ? pricingPolicy(job.pricingPolicyId)
                : undefined;
              if (!policy)
                return yield* failure("invalid", "Unknown native pricing policy");
              yield* meteringService.open(
                job.id,
                job.credits,
                policy,
                job.deadlineAt,
              );
              return true;
            })
          : credits
              .reserveInternal(
                job.id,
                job.credits,
                `native:${job.target}:${job.kind}`,
                Math.min(86400000, remaining + 3600000),
              )
              .pipe(Effect.as(true))
      ).pipe(
        Effect.catchTag("DomainError", (error) =>
          error.code === "conflict"
            ? nativeJobs.cancel(jobId).pipe(Effect.as(false))
            : Effect.fail(error),
        ),
      );

      if (!funded) return yield* nativeJobs.get(jobId);
      return yield* nativeJobs.ready(jobId);
    }),
  );
}

export function settleNativeJob(
  env: EdgeEnv,
  tenantId: string,
  jobId: string,
  now = Date.now(),
) {
  return withTenantLayer(env, tenantId, NativeTenantServices, () =>
    Effect.gen(function* () {
      const nativeJobs = yield* NativeJobs;
      const credits = yield* Credits;
      const meteringService = yield* Metering;

      let job = yield* nativeJobs.get(jobId);
      if (
        job.status === "requested" ||
        job.status === "ready" ||
        job.status === "awaiting_approval"
      ) {
        const wasReady = job.status === "ready";
        job = yield* nativeJobs.expire(jobId, now);
        // A ready job belongs to a Temporal worker. Ending here means none of them finished it.
        if (wasReady && job.status === "cancelled")
          yield* Effect.promise(() =>
            captureServerException(env, {
              errorType: "NativeJobUnfinished",
              message: "No worker finished a native job before its deadline",
              tags: { target: job.target },
            }),
          );
      }

      if (job.billingMode === "metered") {
        yield* meteringService
          .close(jobId)
          .pipe(
            Effect.catchTag("DomainError", (error) =>
              error.code === "not_found"
                ? Effect.succeed(null)
                : Effect.fail(error),
            ),
          );
        return job;
      }

      yield* (
        job.status === "succeeded"
          ? credits.commitInternal(job.id, job.credits)
          : credits.releaseInternal(job.id)
      ).pipe(
        Effect.catchTag("DomainError", (error) =>
          job.status !== "succeeded" && error.code === "not_found"
            ? Effect.succeed(null)
            : Effect.fail(error),
        ),
      );
      return job;
    }),
  );
}

/**
 * Settles the credits of jobs past their deadline, and of finished jobs that still hold some. A job
 * that fails does not stop the others, but the sweep fails at the end, so that somebody notices.
 */
export const sweepOverdueNativeJobs = (
  env: EdgeEnv,
  database: DatabaseBinding,
  now = Date.now(),
) =>
  Effect.gen(function* () {
    const jobs = yield* unsettledJobRows(database, now, (job) =>
      jobHoldsCredits(database, job),
    );
    const settled = yield* Effect.validate(jobs, (job) =>
      settleNativeJob(env, job.tenantId, job.id, now).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Failed to settle a native job").pipe(
            Effect.annotateLogs({
              tenantId: job.tenantId,
              jobId: job.id,
              "error.code": error.code,
            }),
          ),
        ),
      ),
    ).pipe(Effect.mapError(([first]) => first));
    return { settled: settled.length };
  });
