import { Credits, Metering } from "@domains/credits";
import { NativeJobSchema, NativeJobs } from "@domains/native-jobs";
import { Outbox, TraceContextSchema } from "@domains/outbox";
import {
  attempt,
  captureServerException,
  failure,
  nativeEventTypes,
  type DatabaseBinding,
  type DatabaseEnv,
  type DomainError,
  type EdgeEnv,
  type NativeMessage,
} from "@tx-agent-kit/runtime";
import type { TenantPlacement } from "@domains/tenancy";
import { Effect, Layer, Schema } from "effect";
import { inTenant, inTenantDatabase, withTenantLayer } from "../platform/context";
import { NativeTenantServices } from "../platform/layers";
import { pricingPolicy } from "./pricing";

const NativeDispatchServices = Layer.mergeAll(NativeJobs.Live, Outbox.Live);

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
      !nativeEventTypes.has(event.type) ||
      typeof event.payload.jobId !== "string"
    )
      return yield* failure("invalid", "Missing or unsupported native event");
    const job = yield* nativeJobs.get(event.payload.jobId);
    if (
      (event.type === "native.completed" &&
        ["requested", "ready", "awaiting_approval"].includes(job.status)) ||
      (event.type === "native.cancelled" && job.status !== "cancelled")
    )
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

/**
 * Reserve credits (or open metered budget) and transition a requested native job to ready.
 * Resolves tenant placement once and does NOT duplicate queue push (NativeJobWorkflow owns dispatch).
 */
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

export function acceptNativeDelivery(env: DatabaseEnv, message: NativeMessage) {
  return inTenant(
    env,
    message.tenantId,
    Outbox.use((s) => s.delivered(message.eventId, "temporal")),
    Outbox.Live,
  );
}

/**
 * Push a verified native outbox event to the dispatch queue once (idempotent against
 * already-accepted deliveries). Resolves tenant placement once.
 */
export function pushNativeEvent(env: EdgeEnv, message: NativeMessage) {
  return withTenantLayer(
    env,
    message.tenantId,
    NativeDispatchServices,
    (placement) =>
      Effect.gen(function* () {
        yield* loadNativeDispatchScoped(message, placement);
        if (env.TEMPORAL_ENABLED !== "true")
          return yield* failure("unavailable", "Temporal is disabled");
        if (env.NATIVE_TRANSPORT === "postgres") return { ok: true };
        const outbox = yield* Outbox;
        const [receipt] = yield* outbox.delivery(message.eventId, "temporal");
        if (receipt?.status === "accepted") return { ok: true };
        const dispatch = env.NATIVE_DISPATCH;
        if (!dispatch)
          return yield* failure("unavailable", "Native dispatch Queue is missing");
        yield* attempt(() => dispatch.send(message));
        return { ok: true };
      }),
  );
}

/** A native job with the outbox event that drives it; also the native bridge's "load" response body. */
export const NativeDispatchSchema = Schema.Struct({
  event: Schema.Struct({
    id: Schema.String,
    type: Schema.String,
    traceContext: Schema.optionalKey(Schema.NullOr(TraceContextSchema)),
  }),
  job: NativeJobSchema,
  databaseId: Schema.String,
});
export type NativeDispatch = typeof NativeDispatchSchema.Type;

export function failNativeDelivery(
  env: DatabaseEnv,
  message: NativeMessage,
  attempts: number,
) {
  return withTenantLayer(
    env,
    message.tenantId,
    NativeDispatchServices,
    (placement) =>
      Effect.gen(function* () {
        yield* loadNativeDispatchScoped(message, placement);
        const outbox = yield* Outbox;
        return yield* outbox.deliveryFailed(message.eventId, attempts);
      }),
  );
}

export function nativeDeliveryState(env: DatabaseEnv, message: NativeMessage) {
  return inTenant(
    env,
    message.tenantId,
    Outbox.use((s) => s.delivery(message.eventId, "temporal")),
    Outbox.Live,
  );
}

export const loadEventTrace = (env: DatabaseEnv, message: NativeMessage) =>
  inTenant(
    env,
    message.tenantId,
    Outbox.use((s) => s.get(message.eventId)),
    Outbox.Live,
  ).pipe(Effect.map((rows) => rows[0]?.traceContext ?? null));

/** Tells Sentry about an outbox event that failed for good. */
export const reportDeadEvent = (
  env: EdgeEnv,
  event: string,
  code: DomainError["code"],
) =>
  captureServerException(env, {
    errorType: "EventDeliveryFailed",
    message: "An outbox event failed for five days and will not be tried again",
    tags: { event, code },
  });

const NATIVE_CREATED_INITIAL_BACKOFF_MS = 60_000;
const NATIVE_CREATED_MAX_BACKOFF_MS = 30 * 60_000;
const NATIVE_CREATED_DEAD_AFTER_MS = 5 * 24 * 60 * 60 * 1000;

export interface DrainNativeCreatedResult {
  readonly fetched: number;
  readonly processed: number;
  readonly failed: number;
}

export interface SweepOverdueNativeJobsResult {
  readonly settled: number;
  readonly failed: number;
}

/**
 * Process unpublished `native.job.created` outbox events on a shard:
 * prepare each job (reserving credits or opening its metered budget and
 * emitting `native.requested`) and mark the creation event published.
 */
export function drainNativeCreatedEvents(
  env: EdgeEnv,
  database: DatabaseBinding,
  limit = 50,
): Effect.Effect<DrainNativeCreatedResult, DomainError> {
  return Effect.gen(function* () {
    const now = Date.now();
    const { results } = yield* attempt(() =>
      database
        .prepare(
          `SELECT e.id, e.tenant_id, e.created_at
           FROM domain_events e
           LEFT JOIN event_deliveries d
             ON d.event_id = e.id
            AND d.tenant_id = e.tenant_id
            AND d.consumer = 'worker'
           WHERE e.published_at IS NULL
             AND e.type = 'native.job.created'
             AND (
               d.status IS NULL
               OR (d.status = 'pending' AND (d.next_attempt_at IS NULL OR d.next_attempt_at <= ?))
             )
           ORDER BY e.created_at ASC, e.id ASC
           LIMIT ?`,
        )
        .bind(now, limit)
        .all<{ id: string; tenant_id: string; created_at: number }>(),
    );
    let processed = 0;
    let failed = 0;
    for (const row of results) {
      const outcome = yield* Effect.gen(function* () {
        const [event] = yield* inTenantDatabase(
          env,
          database,
          row.tenant_id,
          Outbox.use((s) => s.get(row.id)),
          Outbox.Live,
        );
        if (!event || event.publishedAt !== null) return "skip" as const;
        if (
          event.type !== "native.job.created" ||
          typeof event.payload.jobId !== "string"
        ) {
          return yield* failure("invalid", "Invalid native.job.created event");
        }
        yield* prepareNativeJob(env, row.tenant_id, event.payload.jobId);
        yield* inTenantDatabase(
          env,
          database,
          row.tenant_id,
          Outbox.use((s) => s.published(row.id)),
          Outbox.Live,
        );
        yield* attempt(() =>
          database
            .prepare(
              "UPDATE event_deliveries SET status = 'accepted', accepted_at = ? WHERE id = ? AND tenant_id = ?",
            )
            .bind(Date.now(), `${row.tenant_id}:worker:${row.id}`, row.tenant_id)
            .run(),
        ).pipe(Effect.ignore);
        return "processed" as const;
      }).pipe(
        Effect.catchTag("DomainError", (error) =>
          Effect.gen(function* () {
            const failNow = Date.now();
            const isDead =
              failNow - row.created_at >= NATIVE_CREATED_DEAD_AFTER_MS;
            const nextStatus = isDead ? "dead" : "pending";
            const initialNextAttemptAt = isDead
              ? failNow
              : failNow + NATIVE_CREATED_INITIAL_BACKOFF_MS;
            const gaveUp = yield* attempt(() =>
              database
                .prepare(
                  `INSERT INTO event_deliveries (id, tenant_id, event_id, consumer, status, attempts, next_attempt_at)
                   VALUES (?, ?, ?, 'worker', ?, 1, ?)
                   ON CONFLICT (id) DO UPDATE
                   SET status = EXCLUDED.status,
                       attempts = event_deliveries.attempts + 1,
                       next_attempt_at = CASE
                         WHEN EXCLUDED.status = 'pending' THEN
                           CAST(? AS bigint) + LEAST(
                             CAST(? AS bigint),
                             CAST(? AS bigint) * (CAST(1 AS bigint) << CAST(LEAST(GREATEST(event_deliveries.attempts, 0), 10) AS integer))
                           )
                         ELSE CAST(? AS bigint)
                       END
                   WHERE event_deliveries.tenant_id = EXCLUDED.tenant_id
                     AND event_deliveries.status = 'pending'`,
                )
                .bind(
                  `${row.tenant_id}:worker:${row.id}`,
                  row.tenant_id,
                  row.id,
                  nextStatus,
                  initialNextAttemptAt,
                  failNow,
                  NATIVE_CREATED_MAX_BACKOFF_MS,
                  NATIVE_CREATED_INITIAL_BACKOFF_MS,
                  failNow,
                )
                .run(),
            ).pipe(
              Effect.map(({ meta }) => isDead && meta.changes > 0),
              Effect.orElseSucceed(() => false),
            );
            yield* Effect.logWarning(
              "Failed to process native.job.created event",
              {
                tenantId: row.tenant_id,
                eventId: row.id,
                code: error.code,
                deliveryStatus: nextStatus,
              },
            );
            if (gaveUp)
              yield* Effect.promise(() =>
                reportDeadEvent(env, "native.job.created", error.code),
              );
            return "failed" as const;
          }),
        ),
      );
      if (outcome === "processed") processed += 1;
      else if (outcome === "failed") failed += 1;
    }
    return { fetched: results.length, processed, failed };
  });
}

/**
 * Settle overdue active native jobs (past deadline_at) and any terminal native jobs
 * that still hold an unsettled credit reservation, open metered budget, or orphaned budget funding.
 */
export function sweepOverdueNativeJobs(
  env: EdgeEnv,
  database: DatabaseBinding,
  now = Date.now(),
  limit = 50,
): Effect.Effect<SweepOverdueNativeJobsResult, DomainError> {
  return Effect.gen(function* () {
    const { results } = yield* attempt(() =>
      database
        .prepare(
          `SELECT j.id, j.tenant_id
           FROM native_jobs j
           WHERE (j.status IN ('requested', 'ready', 'awaiting_approval') AND j.deadline_at <= ?)
              OR (j.status IN ('succeeded', 'failed', 'cancelled')
                  AND (
                    EXISTS (
                      SELECT 1 FROM credit_reservations r
                      WHERE r.tenant_id = j.tenant_id AND r.id = j.id AND r.state = 'held'
                    )
                    OR EXISTS (
                      SELECT 1 FROM job_budgets b
                      WHERE b.tenant_id = j.tenant_id AND b.job_id = j.id AND b.status IN ('active', 'awaiting_approval')
                    )
                    OR EXISTS (
                      SELECT 1 FROM budget_fundings f
                      JOIN credit_reservations r
                        ON r.tenant_id = f.tenant_id AND r.id = f.reservation_id
                      WHERE f.tenant_id = j.tenant_id AND f.job_id = j.id AND r.state = 'held'
                    )
                  ))
           ORDER BY j.deadline_at
           LIMIT ?`,
        )
        .bind(now, limit)
        .all<{ id: string; tenant_id: string }>(),
    );
    let settled = 0;
    let failed = 0;
    for (const row of results) {
      const outcome = yield* settleNativeJob(
        env,
        row.tenant_id,
        row.id,
        now,
      ).pipe(
        Effect.as(true),
        Effect.catchTag("DomainError", (error) =>
          Effect.logWarning("Failed to settle overdue native job", {
            tenantId: row.tenant_id,
            jobId: row.id,
            code: error.code,
          }).pipe(Effect.as(false)),
        ),
      );
      if (outcome) settled += 1;
      else failed += 1;
    }
    return { settled, failed };
  });
}
