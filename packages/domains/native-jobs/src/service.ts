import type { JsonObject } from "@tx-agent-kit/runtime";
import { eventRow } from "@tx-agent-kit/outbox";
import {
  canonicalJson,
  nativeEventId,
  nativeResumeEventId,
  Database,
  attempt,
  authDatabaseProvider,
  failure,
  required,
} from "@tx-agent-kit/runtime";
import { Filter, type ListQueryInput } from "@tx-agent-kit/query";
import {
  defineTableListQuery,
  runListQuery,
} from "@tx-agent-kit/query/drizzle";
import { and, desc, eq } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import {
  NativeJobListQuery,
  type NativeJobRecord,
  type NativeJobRow,
  type RequestNativeJob,
} from "./api";
import { nativeJobs } from "./schema";

type CheckDtoParity<Dto, Row extends Dto> = [
  keyof Row extends keyof Dto ? true : never,
  keyof Dto extends keyof Row ? true : never,
];
const _nativeJobDtoParity: CheckDtoParity<
  NativeJobRecord,
  typeof nativeJobs.$inferSelect
> = [true, true];
void _nativeJobDtoParity;

const NativeJobTableQuery = defineTableListQuery(nativeJobs, {
  name: NativeJobListQuery.name,
  id: nativeJobs.id,
  defaultSort: NativeJobListQuery.defaultSort,
  sortable: {
    createdAt: nativeJobs.createdAt,
    deadlineAt: nativeJobs.deadlineAt,
    status: nativeJobs.status,
    credits: nativeJobs.credits,
    id: nativeJobs.id,
  },
  filters: {
    status: {
      column: nativeJobs.status,
      filter: Filter.enum([
        "requested",
        "ready",
        "awaiting_approval",
        "succeeded",
        "failed",
        "cancelled",
      ]),
    },
    target: {
      column: nativeJobs.target,
      filter: Filter.enum(["rendering", "agent-runtime"]),
    },
    billingMode: {
      column: nativeJobs.billingMode,
      filter: Filter.enum(["fixed", "metered"]),
    },
    kind: { column: nativeJobs.kind, filter: Filter.text() },
  },
});
const terminal = (status: NativeJobRow["status"]) =>
  !["requested", "ready", "awaiting_approval"].includes(status);
export class NativeJobs extends Context.Service<NativeJobs>()(
  "@tx-agent-kit/native-jobs/service/NativeJobs",
  {
    make: Effect.gen(function* () {
      const { tenantId, tenantClient: db, tenant } = yield* Database;
      const get = (id: string) =>
        attempt(() =>
          db
            .select()
            .from(nativeJobs)
            .where(
              and(eq(nativeJobs.tenantId, tenantId), eq(nativeJobs.id, id)),
            )
            .limit(1),
        ).pipe(
          Effect.flatMap((rows) => required(rows[0], "Native job not found")),
        );
      const transition = (
        id: string,
        status: NativeJobRow["status"],
        result: JsonObject | null,
      ) =>
        Effect.gen(function* () {
          const row = yield* get(id);
          if (terminal(row.status)) {
            if (
              row.status === status &&
              canonicalJson(row.result) === canonicalJson(result)
            )
              return row;
            if (row.status === "cancelled") return row;
            return yield* failure("conflict", "Native job already completed differently");
          }
          if (status === "succeeded" && row.deadlineAt <= Date.now())
            return yield* failure("conflict", "Native job deadline expired");
          const event = yield* eventRow(
            tenantId,
            "native.completed",
            { jobId: id },
            nativeEventId("completed", tenantId, id),
          );
          const cancel = yield* eventRow(
            tenantId,
            "native.cancelled",
            { jobId: id },
            nativeEventId("cancelled", tenantId, id),
          );
          yield* attempt(() =>
            tenant.batch([
              tenant
                .prepare(
                  "UPDATE native_jobs SET status = ?, result = ?, completed_at = ? WHERE id = ? AND tenant_id = ? AND status IN ('requested','ready','awaiting_approval')",
                )
                .bind(
                  status,
                  result === null ? null : JSON.stringify(result),
                  Date.now(),
                  id,
                  tenantId,
                ),
              tenant
                .prepare(
                  "INSERT INTO domain_events (id,tenant_id,type,payload,created_at,trace_context) SELECT ?,tenant_id,?,?,?,? FROM native_jobs WHERE id = ? AND tenant_id = ? AND status = ? ON CONFLICT DO NOTHING",
                )
                .bind(
                  event.id,
                  event.type,
                  JSON.stringify(event.payload),
                  event.createdAt,
                  event.traceContext
                    ? JSON.stringify(event.traceContext)
                    : null,
                  id,
                  tenantId,
                  status,
                ),
              ...(status === "cancelled"
                ? [
                    tenant
                      .prepare(
                        "INSERT INTO domain_events (id,tenant_id,type,payload,created_at,trace_context) SELECT ?,tenant_id,?,?,?,? FROM native_jobs WHERE id = ? AND tenant_id = ? AND status = 'cancelled' ON CONFLICT DO NOTHING",
                      )
                      .bind(
                        cancel.id,
                        cancel.type,
                        JSON.stringify(cancel.payload),
                        cancel.createdAt,
                        cancel.traceContext
                          ? JSON.stringify(cancel.traceContext)
                          : null,
                        id,
                        tenantId,
                      ),
                  ]
                : []),
            ]),
          );
          const final = yield* get(id);
          if (final.status !== status && final.status !== "cancelled")
            return yield* failure("conflict", "Native job completed concurrently");
          if (
            final.status === status &&
            canonicalJson(final.result) !== canonicalJson(result)
          )
            return yield* failure(
                "conflict",
                "Native completion changed its result concurrently",
              );
          return final;
        });
      return {
        get,
        list: () =>
          attempt(() =>
            db
              .select()
              .from(nativeJobs)
              .where(eq(nativeJobs.tenantId, tenantId))
              .orderBy(desc(nativeJobs.createdAt))
              .limit(100),
          ),
        listPage: (
          input: ListQueryInput<typeof NativeJobListQuery> = {},
        ) =>
          runListQuery(db, nativeJobs, NativeJobTableQuery, input, {
            scopeKey: `tenant:${tenantId}`,
            where: [eq(nativeJobs.tenantId, tenantId)],
            dialect: authDatabaseProvider,
          }).pipe(
            Effect.mapError((err) =>
              err._tag === "QueryError"
                ? failure("invalid", err.message)
                : failure("unavailable", err.message),
            ),
          ),
        request: (raw: typeof RequestNativeJob.Type) =>
          Effect.gen(function* () {
            if ((raw.credits !== undefined) === (raw.billing !== undefined))
              return yield* failure(
                  "invalid",
                  "Choose fixed credits or a metered billing budget",
                );
            const input = {
              id: raw.id,
              target: raw.target,
              kind: raw.kind,
              input: raw.input,
              deadlineAt: raw.deadlineAt,
              credits: raw.billing?.budgetCredits ?? raw.credits ?? 0,
              billingMode: raw.billing
                ? ("metered" as const)
                : ("fixed" as const),
              pricingPolicyId: raw.billing?.pricingPolicyId ?? null,
            };
            const now = Date.now();
            yield* Schema.decodeUnknownEffect(Schema.JsonObject)(
              input.input,
            ).pipe(
              Effect.mapError(() =>
                failure("invalid", "Native input must be a JSON object"),
              ),
            );
            if (
              !input.id ||
              input.id.length > 128 ||
              !["rendering", "agent-runtime"].includes(input.target) ||
              !input.kind ||
              input.kind.length > 128 ||
              !Number.isSafeInteger(input.credits) ||
              input.credits < 1 ||
              !Number.isSafeInteger(input.deadlineAt) ||
              JSON.stringify(input.input).length > 16384
            )
              return yield* failure(
                  "invalid",
                  "Native job needs a valid target, bounded input, positive credits and a deadline within 23 hours",
                );
            const [existing] = yield* attempt(() =>
              db
                .select()
                .from(nativeJobs)
                .where(
                  and(
                    eq(nativeJobs.id, input.id),
                    eq(nativeJobs.tenantId, tenantId),
                  ),
                )
                .limit(1),
            );
            if (
              !existing &&
              (input.deadlineAt <= now || input.deadlineAt > now + 23 * 3600000)
            )
              return yield* failure(
                  "invalid",
                  "New native jobs need a deadline within 23 hours",
                );
            const event = yield* eventRow(
              tenantId,
              "native.job.created",
              { jobId: input.id },
              nativeEventId("created", tenantId, input.id),
            );
            yield* attempt(() =>
              tenant.batch([
                tenant
                  .prepare(
                    "INSERT INTO native_jobs (id, tenant_id, target, kind, input, status, credits, billing_mode, pricing_policy_id, deadline_at, created_at) VALUES (?, ?, ?, ?, ?, 'requested', ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                  )
                  .bind(
                    input.id,
                    tenantId,
                    input.target,
                    input.kind,
                    JSON.stringify(input.input),
                    input.credits,
                    input.billingMode,
                    input.pricingPolicyId,
                    input.deadlineAt,
                    now,
                  ),
                tenant
                  .prepare(
                    "INSERT INTO domain_events (id, tenant_id, type, payload, created_at, trace_context) SELECT ?, tenant_id, ?, ?, ?, ? FROM native_jobs WHERE tenant_id = ? AND id = ? ON CONFLICT DO NOTHING",
                  )
                  .bind(
                    event.id,
                    event.type,
                    JSON.stringify(event.payload),
                    event.createdAt,
                    event.traceContext
                      ? JSON.stringify(event.traceContext)
                      : null,
                    tenantId,
                    input.id,
                  ),
              ]),
            );
            const row = yield* get(input.id);
            if (
              row.target !== input.target ||
              row.kind !== input.kind ||
              row.credits !== input.credits ||
              row.billingMode !== input.billingMode ||
              row.pricingPolicyId !== input.pricingPolicyId ||
              row.deadlineAt !== input.deadlineAt ||
              canonicalJson(row.input) !== canonicalJson(input.input)
            )
              return yield* failure("conflict", "Native request retry changed arguments");
            return row;
          }),
        ready: (id: string) =>
          Effect.gen(function* () {
            const event = yield* eventRow(
              tenantId,
              "native.requested",
              { jobId: id },
              nativeEventId("requested", tenantId, id),
            );
            yield* attempt(() =>
              tenant.batch([
                tenant
                  .prepare(
                    "UPDATE native_jobs SET status = 'ready' WHERE id = ? AND tenant_id = ? AND status = 'requested'",
                  )
                  .bind(id, tenantId),
                tenant
                  .prepare(
                    "INSERT INTO domain_events (id,tenant_id,type,payload,created_at,trace_context) SELECT ?,tenant_id,?,?,?,? FROM native_jobs WHERE id = ? AND tenant_id = ? AND status = 'ready' ON CONFLICT DO NOTHING",
                  )
                  .bind(
                    event.id,
                    event.type,
                    JSON.stringify(event.payload),
                    event.createdAt,
                    event.traceContext
                      ? JSON.stringify(event.traceContext)
                      : null,
                    id,
                    tenantId,
                  ),
              ]),
            );
            return yield* get(id);
          }),
        complete: (
          id: string,
          status: "succeeded" | "failed",
          result: JsonObject,
        ) =>
          Effect.gen(function* () {
            yield* Schema.decodeUnknownEffect(Schema.JsonObject)(result).pipe(
              Effect.mapError(() =>
                failure("invalid", "Native result must be a JSON object"),
              ),
            );
            const row = yield* get(id);
            if (
              status === "succeeded" &&
              (row.status === "requested" ||
                row.status === "awaiting_approval")
            )
              return yield* failure(
                "conflict",
                row.status === "awaiting_approval"
                  ? "Job is awaiting approval"
                  : "Job has not reserved credits",
              );
            if (JSON.stringify(result).length > 16384)
              return yield* failure(
                  "invalid",
                  "Store large results externally and return an object reference",
                );
            return yield* transition(id, status, result);
          }),
        checkpoint: (id: string, value: JsonObject, pause = false) =>
          Effect.gen(function* () {
            if (JSON.stringify(value).length > 16384)
              return yield* failure("invalid", "Checkpoint exceeds the payload limit");
            yield* attempt(() =>
              tenant
                .prepare(
                  "UPDATE native_jobs SET checkpoint=?,status=? WHERE tenant_id=? AND id=? AND status='ready' AND billing_mode='metered'",
                )
                .bind(
                  JSON.stringify(value),
                  pause ? "awaiting_approval" : "ready",
                  tenantId,
                  id,
                )
                .run(),
            );
            return yield* get(id);
          }),
        resume: (id: string, reference: string) =>
          Effect.gen(function* () {
            const event = yield* eventRow(
              tenantId,
              "native.resumed",
              { jobId: id },
              yield* attempt(() => nativeResumeEventId(id, reference, tenantId)),
            );
            const now = Date.now();
            // The event is written before the update, under the same condition, so it exists
            // only if this call moves the job out of awaiting_approval.
            yield* attempt(() =>
              tenant.batch([
                tenant
                  .prepare(
                    "INSERT INTO domain_events(id,tenant_id,type,payload,created_at,trace_context) SELECT ?,tenant_id,?,?,?,? FROM native_jobs WHERE tenant_id=? AND id=? AND status='awaiting_approval' AND deadline_at>? ON CONFLICT DO NOTHING",
                  )
                  .bind(
                    event.id,
                    event.type,
                    JSON.stringify(event.payload),
                    event.createdAt,
                    event.traceContext
                      ? JSON.stringify(event.traceContext)
                      : null,
                    tenantId,
                    id,
                    now,
                  ),
                tenant
                  .prepare(
                    "UPDATE native_jobs SET status='ready' WHERE tenant_id=? AND id=? AND status='awaiting_approval' AND deadline_at>?",
                  )
                  .bind(tenantId, id, now),
              ]),
            );
            return yield* get(id);
          }),
        cancel: (id: string) => transition(id, "cancelled", null),
        expire: (id: string, now = Date.now()) =>
          Effect.gen(function* () {
            const row = yield* get(id);
            if (terminal(row.status)) return row;
            if (row.deadlineAt > now)
              return yield* failure("conflict", "Job deadline has not expired");
            return yield* transition(id, "cancelled", null);
          }),
        isTerminal: terminal,
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}
