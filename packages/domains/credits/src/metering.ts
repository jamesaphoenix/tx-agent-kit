import { BigDecimal, Context, Effect, Layer, Schema } from "effect";
import { and, asc, eq } from "drizzle-orm";
import { createSelectSchema } from "drizzle-orm/effect-schema";
import {
  Database,
  canonicalJson,
  attempt,
  failure,
  required,
  type JsonObject,
} from "@tx-agent-kit/runtime";
import { Credits } from "./service";
import { jobBudgets, budgetRequests } from "./schema";
import { budgetFundings, meteredActions } from "./schema.internal";
import { priceUsage, type PricingPolicy } from "./cost";

export const MeteredActionSchema = createSelectSchema(meteredActions, {
  result: Schema.NullOr(Schema.JsonObject),
});
export interface UsageReport {
  credits: number;
  providerReference: string;
  providerCostUsd: string;
  result: JsonObject;
  reconciledBy?: string;
}
const positive = (value: number) => Number.isSafeInteger(value) && value > 0;
export class Metering extends Context.Service<Metering>()(
  "@tx-agent-kit/credits/metering",
  {
    make: Effect.gen(function* () {
      const { tenantId, tenant, tenantClient: db } = yield* Database;
      const credits = yield* Credits;
      const get = (jobId: string) =>
        attempt(() =>
          db
            .select()
            .from(jobBudgets)
            .where(
              and(
                eq(jobBudgets.tenantId, tenantId),
                eq(jobBudgets.jobId, jobId),
              ),
            )
            .limit(1),
        ).pipe(
          Effect.flatMap((rows) => required(rows[0], "Job budget not found")),
        );
      const action = (jobId: string, actionId: string) =>
        attempt(() =>
          db
            .select()
            .from(meteredActions)
            .where(
              and(
                eq(meteredActions.tenantId, tenantId),
                eq(meteredActions.jobId, jobId),
                eq(meteredActions.actionId, actionId),
              ),
            )
            .limit(1),
        ).pipe(Effect.map((rows) => rows[0]));
      const request = (id: string) =>
        attempt(() =>
          db
            .select()
            .from(budgetRequests)
            .where(
              and(
                eq(budgetRequests.tenantId, tenantId),
                eq(budgetRequests.id, id),
              ),
            )
            .limit(1),
        ).pipe(
          Effect.flatMap((rows) =>
            required(rows[0], "Budget request not found"),
          ),
        );
      const record = (
        jobId: string,
        actionId: string,
        claimToken: string,
        report: UsageReport,
      ) =>
        Effect.gen(function* () {
          const row = yield* required(
            yield* action(jobId, actionId),
            "Action not found",
          );
          if (
            !Number.isSafeInteger(report.credits) ||
            report.credits < 0 ||
            report.credits > row.maxCredits ||
            !report.providerReference ||
            JSON.stringify(report.result).length > 16384
          )
            return yield* failure(
                "invalid",
                "Usage needs a provider reference, bounded result and cost within its allocation",
              );
          if (!report.reconciledBy) {
            const budget = yield* get(jobId);
            const priced = yield* priceUsage(
              report.providerCostUsd,
              budget.policy,
            );
            if (priced.chargedCredits !== report.credits)
              return yield* failure(
                  "invalid",
                  "Usage credits do not match the frozen pricing policy",
                );
          }
          if (row.state === "recorded") {
            if (
              row.actualCredits !== report.credits ||
              row.providerReference !== report.providerReference ||
              row.providerCostUsd !== report.providerCostUsd ||
              canonicalJson(row.result) !== canonicalJson(report.result)
            )
              return yield* failure("conflict", "Usage retry changed its evidence");
            return row;
          }
          if (
            row.claimToken !== claimToken ||
            !["started", "uncertain"].includes(row.state)
          )
            return yield* failure("conflict", "Action is not claimed by this execution");
          yield* attempt(() =>
            tenant.batch([
              tenant
                .prepare(
                  "UPDATE job_budgets SET allocated_credits=allocated_credits-?,spent_credits=spent_credits+? WHERE tenant_id=? AND job_id=? AND status!='closed' AND EXISTS(SELECT 1 FROM metered_actions WHERE tenant_id=? AND job_id=? AND action_id=? AND claim_token=? AND state IN ('started','uncertain'))",
                )
                .bind(
                  row.maxCredits,
                  report.credits,
                  tenantId,
                  jobId,
                  tenantId,
                  jobId,
                  actionId,
                  claimToken,
                ),
              tenant
                .prepare(
                  "UPDATE metered_actions SET state='recorded',actual_credits=?,provider_reference=?,provider_cost_usd=?,result=?,reconciled_by=?,completed_at=? WHERE tenant_id=? AND job_id=? AND action_id=? AND claim_token=? AND state IN ('started','uncertain')",
                )
                .bind(
                  report.credits,
                  report.providerReference,
                  report.providerCostUsd,
                  JSON.stringify(report.result),
                  report.reconciledBy ?? null,
                  Date.now(),
                  tenantId,
                  jobId,
                  actionId,
                  claimToken,
                ),
            ]),
          );
          const final = yield* required(
            yield* action(jobId, actionId),
            "Action not found",
          );
          if (
            final.state !== "recorded" ||
            final.actualCredits !== report.credits ||
            final.providerReference !== report.providerReference ||
            final.providerCostUsd !== report.providerCostUsd ||
            canonicalJson(final.result) !== canonicalJson(report.result)
          )
            return yield* failure(
                "conflict",
                "Action was recorded concurrently with different evidence",
              );
          return final;
        });
      return {
        get,
        action,
        request,
        actions: (jobId: string) =>
          attempt(() =>
            db
              .select()
              .from(meteredActions)
              .where(
                and(
                  eq(meteredActions.tenantId, tenantId),
                  eq(meteredActions.jobId, jobId),
                ),
              )
              .orderBy(
                asc(meteredActions.createdAt),
                asc(meteredActions.actionId),
              )
              .limit(100),
          ),
        publicActions: (jobId: string) =>
          attempt(() =>
            db
              .select({
                tenantId: meteredActions.tenantId,
                jobId: meteredActions.jobId,
                actionId: meteredActions.actionId,
                operation: meteredActions.operation,
                maxCredits: meteredActions.maxCredits,
                state: meteredActions.state,
                actualCredits: meteredActions.actualCredits,
                reconciledBy: meteredActions.reconciledBy,
                providerReference: meteredActions.providerReference,
                providerCostUsd: meteredActions.providerCostUsd,
                result: meteredActions.result,
                createdAt: meteredActions.createdAt,
                completedAt: meteredActions.completedAt,
              })
              .from(meteredActions)
              .where(
                and(
                  eq(meteredActions.tenantId, tenantId),
                  eq(meteredActions.jobId, jobId),
                ),
              )
              .orderBy(
                asc(meteredActions.createdAt),
                asc(meteredActions.actionId),
              )
              .limit(100),
          ),
        requests: (jobId: string) =>
          attempt(() =>
            db
              .select()
              .from(budgetRequests)
              .where(
                and(
                  eq(budgetRequests.tenantId, tenantId),
                  eq(budgetRequests.jobId, jobId),
                ),
              )
              .orderBy(asc(budgetRequests.createdAt))
              .limit(100),
          ),
        open: (
          jobId: string,
          limitCredits: number,
          policy: PricingPolicy,
          deadlineAt: number,
        ) =>
          Effect.gen(function* () {
            if (
              !jobId ||
              !positive(limitCredits) ||
              deadlineAt <= Date.now() ||
              deadlineAt > Date.now() + 23 * 3600000
            )
              return yield* failure("invalid", "Invalid metered budget or deadline");
            yield* priceUsage("0", policy);
            const existing = yield* attempt(() =>
              db
                .select()
                .from(jobBudgets)
                .where(
                  and(
                    eq(jobBudgets.tenantId, tenantId),
                    eq(jobBudgets.jobId, jobId),
                  ),
                )
                .limit(1),
            );
            if (existing[0]) {
              const [funding] = yield* attempt(() =>
                db
                  .select()
                  .from(budgetFundings)
                  .where(
                    and(
                      eq(budgetFundings.tenantId, tenantId),
                      eq(budgetFundings.reservationId, jobId),
                    ),
                  )
                  .limit(1),
              );
              if (
                funding?.amount !== limitCredits ||
                canonicalJson(existing[0].policy) !== canonicalJson(policy) ||
                existing[0].deadlineAt !== deadlineAt
              )
                return yield* failure(
                    "conflict",
                    "Budget retry changed its pricing or funding",
                  );
              return existing[0];
            }
            yield* credits.reserveInternal(
              jobId,
              limitCredits,
              "native:metered",
              Math.min(86400000, deadlineAt - Date.now() + 3600000),
            );
            yield* attempt(() =>
              db.batch([
                db
                  .insert(jobBudgets)
                  .values({
                    tenantId,
                    jobId,
                    limitCredits,
                    policy,
                    deadlineAt,
                    createdAt: Date.now(),
                  })
                  .onConflictDoNothing(),
                db
                  .insert(budgetFundings)
                  .values({
                    tenantId,
                    jobId,
                    reservationId: jobId,
                    amount: limitCredits,
                    createdAt: Date.now(),
                  })
                  .onConflictDoNothing(),
              ]),
            ).pipe(
              Effect.onError(() =>
                credits.releaseInternal(jobId).pipe(Effect.ignore),
              ),
            );
            const final = yield* get(jobId);
            if (
              canonicalJson(final.policy) !== canonicalJson(policy) ||
              final.deadlineAt !== deadlineAt
            )
              return yield* failure(
                  "conflict",
                  "Budget created concurrently with different pricing",
                );
            return final;
          }),
        allocate: (
          jobId: string,
          actionId: string,
          operation: string,
          maxCredits: number,
        ) =>
          Effect.gen(function* () {
            if (
              !positive(maxCredits) ||
              !actionId ||
              actionId.length > 256 ||
              !operation ||
              operation.length > 128
            )
              return yield* failure("invalid", "Invalid metered action");
            const budget = yield* get(jobId);
            if (budget.deadlineAt <= Date.now())
              return yield* failure("conflict", "Job deadline expired");
            const token = crypto.randomUUID();
            yield* attempt(() =>
              tenant.batch([
                tenant
                  .prepare(
                    "INSERT INTO metered_actions(tenant_id,job_id,action_id,operation,max_credits,state,claim_token,created_at) SELECT tenant_id,job_id,?,?,?,'reserved',?,? FROM job_budgets WHERE tenant_id=? AND job_id=? AND status='active' AND spent_credits+allocated_credits+?<=limit_credits ON CONFLICT DO NOTHING",
                  )
                  .bind(
                    actionId,
                    operation,
                    maxCredits,
                    token,
                    Date.now(),
                    tenantId,
                    jobId,
                    maxCredits,
                  ),
                tenant
                  .prepare(
                    "UPDATE job_budgets SET allocated_credits=allocated_credits+? WHERE tenant_id=? AND job_id=? AND EXISTS(SELECT 1 FROM metered_actions WHERE tenant_id=? AND job_id=? AND action_id=? AND claim_token=?)",
                  )
                  .bind(
                    maxCredits,
                    tenantId,
                    jobId,
                    tenantId,
                    jobId,
                    actionId,
                    token,
                  ),
              ]),
            );
            const row = yield* action(jobId, actionId);
            if (!row) return null;
            if (row.maxCredits !== maxCredits || row.operation !== operation)
              return yield* failure("conflict", "Action retry changed its allocation");
            return row;
          }),
        claim: (jobId: string, actionId: string) =>
          Effect.gen(function* () {
            const token = crypto.randomUUID();
            yield* attempt(() =>
              tenant
                .prepare(
                  "UPDATE metered_actions SET state='started',claim_token=? WHERE tenant_id=? AND job_id=? AND action_id=? AND state='reserved' AND EXISTS(SELECT 1 FROM job_budgets WHERE tenant_id=? AND job_id=? AND status='active' AND deadline_at>?)",
                )
                .bind(
                  token,
                  tenantId,
                  jobId,
                  actionId,
                  tenantId,
                  jobId,
                  Date.now(),
                )
                .run(),
            );
            const row = yield* required(
              yield* action(jobId, actionId),
              "Action not found",
            );
            if (row.state !== "started" || row.claimToken !== token)
              return yield* failure(
                  "conflict",
                  "Action already started; reconcile its provider outcome before retrying",
                );
            return row;
          }),
        record,
        uncertain: (jobId: string, actionId: string) =>
          attempt(() =>
            tenant.batch([
              tenant
                .prepare(
                  "UPDATE metered_actions SET state='uncertain' WHERE tenant_id=? AND job_id=? AND action_id=? AND state='started'",
                )
                .bind(tenantId, jobId, actionId),
              // Only an action left uncertain needs reconciliation. A retry for an action that
              // was already recorded must not lock the budget with nothing to reconcile.
              tenant
                .prepare(
                  "UPDATE job_budgets SET status='reconciliation' WHERE tenant_id=? AND job_id=? AND status!='closed' AND EXISTS(SELECT 1 FROM metered_actions WHERE tenant_id=? AND job_id=? AND action_id=? AND state='uncertain')",
                )
                .bind(tenantId, jobId, tenantId, jobId, actionId),
            ]),
          ).pipe(Effect.asVoid),
        requestIncrease: (jobId: string, newBudgetCredits: number) =>
          Effect.gen(function* () {
            const budget = yield* get(jobId);
            if (
              !positive(newBudgetCredits) ||
              newBudgetCredits <= budget.limitCredits ||
              budget.deadlineAt <= Date.now() ||
              !["active", "awaiting_approval"].includes(budget.status)
            )
              return yield* failure("conflict", "Budget cannot request this increase");
            const id = `${jobId}:${budget.revision}`;
            yield* attempt(() =>
              tenant.batch([
                tenant
                  .prepare(
                    "INSERT INTO budget_requests(tenant_id,id,job_id,expected_revision,requested_budget_credits,status,created_at) SELECT tenant_id,?,job_id,revision,?,'pending',? FROM job_budgets WHERE tenant_id=? AND job_id=? AND revision=? AND status IN ('active','awaiting_approval') ON CONFLICT DO NOTHING",
                  )
                  .bind(
                    id,
                    newBudgetCredits,
                    Date.now(),
                    tenantId,
                    jobId,
                    budget.revision,
                  ),
                tenant
                  .prepare(
                    "UPDATE job_budgets SET status='awaiting_approval' WHERE tenant_id=? AND job_id=? AND revision=? AND status='active'",
                  )
                  .bind(tenantId, jobId, budget.revision),
              ]),
            );
            return yield* request(id);
          }),
        approve: (
          jobId: string,
          id: string,
          expectedRevision: number,
          newBudgetCredits: number,
          actorId: string,
        ) =>
          Effect.gen(function* () {
            const req = yield* request(id);
            const budget = yield* get(jobId);
            if (
              req.jobId !== jobId ||
              req.expectedRevision !== expectedRevision ||
              !actorId ||
              !positive(newBudgetCredits)
            )
              return yield* failure("conflict", "Approval does not match the request");
            if (req.status === "approved") {
              if (req.approvedBudgetCredits !== newBudgetCredits)
                return yield* failure("conflict", "Approval retry changed the amount");
              return budget;
            }
            if (
              req.status !== "pending" ||
              budget.status !== "awaiting_approval" ||
              budget.revision !== expectedRevision ||
              budget.deadlineAt <= Date.now() ||
              newBudgetCredits < req.requestedBudgetCredits ||
              newBudgetCredits <= budget.limitCredits
            )
              return yield* failure("conflict", "Approval is stale, too small or expired");
            const reservationId = `${jobId}:budget:${id}`,
              amount = newBudgetCredits - budget.limitCredits;
            yield* credits.reserveInternal(
              reservationId,
              amount,
              "native:budget-increase",
              Math.min(86400000, budget.deadlineAt - Date.now() + 3600000),
            );
            yield* attempt(() =>
              tenant.batch([
                tenant
                  .prepare(
                    "INSERT INTO budget_fundings(tenant_id,reservation_id,job_id,amount,created_at) SELECT b.tenant_id,?,b.job_id,?,? FROM job_budgets b JOIN budget_requests r ON r.tenant_id=b.tenant_id AND r.job_id=b.job_id WHERE b.tenant_id=? AND b.job_id=? AND b.revision=? AND b.status='awaiting_approval' AND r.id=? AND r.status='pending' ON CONFLICT DO NOTHING",
                  )
                  .bind(
                    reservationId,
                    amount,
                    Date.now(),
                    tenantId,
                    jobId,
                    expectedRevision,
                    id,
                  ),
                tenant
                  .prepare(
                    "UPDATE job_budgets SET limit_credits=?,revision=revision+1,status='active' WHERE tenant_id=? AND job_id=? AND revision=? AND status='awaiting_approval' AND EXISTS(SELECT 1 FROM budget_fundings WHERE tenant_id=? AND reservation_id=?)",
                  )
                  .bind(
                    newBudgetCredits,
                    tenantId,
                    jobId,
                    expectedRevision,
                    tenantId,
                    reservationId,
                  ),
                tenant
                  .prepare(
                    "UPDATE budget_requests SET status='approved',approved_budget_credits=?,decided_by=?,decided_at=? WHERE tenant_id=? AND id=? AND status='pending' AND EXISTS(SELECT 1 FROM budget_fundings WHERE tenant_id=? AND reservation_id=?)",
                  )
                  .bind(
                    newBudgetCredits,
                    actorId,
                    Date.now(),
                    tenantId,
                    id,
                    tenantId,
                    reservationId,
                  ),
              ]),
            ).pipe(
              Effect.onError(() =>
                credits.releaseInternal(reservationId).pipe(Effect.ignore),
              ),
            );
            const final = yield* request(id).pipe(
              Effect.onError(() =>
                credits.releaseInternal(reservationId).pipe(Effect.ignore),
              ),
            );
            if (
              final.status !== "approved" ||
              final.approvedBudgetCredits !== newBudgetCredits
            ) {
              yield* credits.releaseInternal(reservationId);
              return yield* failure("conflict", "Budget changed concurrently");
            }
            return yield* get(jobId);
          }),
        reject: (
          jobId: string,
          id: string,
          expectedRevision: number,
          actorId: string,
        ) =>
          Effect.gen(function* () {
            const req = yield* request(id);
            if (
              req.jobId !== jobId ||
              req.expectedRevision !== expectedRevision ||
              req.status === "approved"
            )
              return yield* failure("conflict", "Budget request cannot be rejected");
            yield* attempt(() =>
              tenant
                .prepare(
                  "UPDATE budget_requests SET status='rejected',decided_by=?,decided_at=? WHERE tenant_id=? AND id=? AND status='pending'",
                )
                .bind(actorId, Date.now(), tenantId, id)
                .run(),
            );
            // The update is a no-op when an approval won the race; report that instead of success.
            const final = yield* request(id);
            if (final.status !== "rejected")
              return yield* failure("conflict", "Budget request was decided concurrently");
            return final;
          }),
        reconcile: (
          jobId: string,
          actionId: string,
          actualCredits: number,
          evidence: string,
          actorId: string,
        ) =>
          Effect.gen(function* () {
            if (!evidence || !actorId)
              return yield* failure(
                  "invalid",
                  "Reconciliation needs evidence and an administrator",
                );
            const row = yield* required(
              yield* action(jobId, actionId),
              "Action not found",
            );
            if (
              row.state === "recorded" &&
              row.reconciledBy === actorId &&
              row.providerReference === evidence &&
              row.actualCredits === actualCredits
            )
              return row;
            // A started call may still be running and report its own usage. close() marks
            // calls interrupted by the end of their job as uncertain.
            if (row.state !== "uncertain")
              return yield* failure(
                  "conflict",
                  "Only uncertain actions need reconciliation",
                );
            const result = yield* record(jobId, actionId, row.claimToken, {
              credits: actualCredits,
              providerReference: evidence,
              providerCostUsd: row.providerCostUsd ?? "0",
              reconciledBy: actorId,
              result: { reconciledBy: actorId, evidence },
            });
            yield* attempt(() =>
              tenant
                .prepare(
                  "UPDATE job_budgets SET status='active' WHERE tenant_id=? AND job_id=? AND status='reconciliation' AND NOT EXISTS(SELECT 1 FROM metered_actions WHERE tenant_id=? AND job_id=? AND state IN ('started','uncertain'))",
                )
                .bind(tenantId, jobId, tenantId, jobId)
                .run(),
            );
            return result;
          }),
        close: (jobId: string) =>
          Effect.gen(function* () {
            yield* get(jobId);
            yield* attempt(() =>
              tenant.batch([
                tenant
                  .prepare(
                    "UPDATE job_budgets SET allocated_credits=allocated_credits-COALESCE((SELECT SUM(max_credits) FROM metered_actions WHERE tenant_id=? AND job_id=? AND state='reserved'),0) WHERE tenant_id=? AND job_id=?",
                  )
                  .bind(tenantId, jobId, tenantId, jobId),
                tenant
                  .prepare(
                    "UPDATE metered_actions SET state='released',completed_at=? WHERE tenant_id=? AND job_id=? AND state='reserved'",
                  )
                  .bind(Date.now(), tenantId, jobId),
                // The job has ended, so a call still marked started can no longer report.
                tenant
                  .prepare(
                    "UPDATE metered_actions SET state='uncertain' WHERE tenant_id=? AND job_id=? AND state='started'",
                  )
                  .bind(tenantId, jobId),
                tenant
                  .prepare(
                    "UPDATE job_budgets SET status=CASE WHEN allocated_credits>0 THEN 'reconciliation' ELSE 'closed' END WHERE tenant_id=? AND job_id=?",
                  )
                  .bind(tenantId, jobId),
                tenant
                  .prepare(
                    "UPDATE budget_requests SET status='rejected',decided_by='system:closed',decided_at=? WHERE tenant_id=? AND job_id=? AND status='pending'",
                  )
                  .bind(Date.now(), tenantId, jobId),
              ]),
            );
            const fundings = yield* attempt(() =>
              db
                .select()
                .from(budgetFundings)
                .where(
                  and(
                    eq(budgetFundings.tenantId, tenantId),
                    eq(budgetFundings.jobId, jobId),
                  ),
                )
                .orderBy(
                  asc(budgetFundings.createdAt),
                  asc(budgetFundings.reservationId),
                ),
            );
            // approve() holds an increase before writing its funding. A crash in between
            // leaves a hold no funding covers and the expiry sweep skips. No request can be
            // approved after the batch above, so release those holds now.
            const funded = new Set(fundings.map((row) => row.reservationId));
            for (const { id } of yield* attempt(() =>
              db
                .select({ id: budgetRequests.id })
                .from(budgetRequests)
                .where(
                  and(
                    eq(budgetRequests.tenantId, tenantId),
                    eq(budgetRequests.jobId, jobId),
                  ),
                ),
            )) {
              const reservationId = `${jobId}:budget:${id}`;
              if (funded.has(reservationId)) continue;
              yield* credits
                .releaseInternal(reservationId)
                .pipe(
                  Effect.catchIf(
                    (error) => error.code === "not_found",
                    () => Effect.void,
                  ),
                );
            }
            const budget = yield* get(jobId);
            if (budget.status !== "closed") return budget;
            const recorded = yield* attempt(() =>
              db
                .select()
                .from(meteredActions)
                .where(
                  and(
                    eq(meteredActions.tenantId, tenantId),
                    eq(meteredActions.jobId, jobId),
                    eq(meteredActions.state, "recorded"),
                  ),
                ),
            );
            let providerCost = BigDecimal.fromNumberUnsafe(0),
              reconciledCredits = 0;
            for (const row of recorded) {
              if (row.reconciledBy) reconciledCredits += row.actualCredits ?? 0;
              else
                providerCost = BigDecimal.sum(
                  providerCost,
                  BigDecimal.fromStringUnsafe(row.providerCostUsd ?? "0"),
                );
            }
            // Intermediate action costs stay exact. Round once at the final job settlement boundary.
            const price = yield* priceUsage(
              BigDecimal.format(providerCost),
              budget.policy,
            );
            const finalCredits = price.chargedCredits + reconciledCredits;
            if (
              !Number.isSafeInteger(finalCredits) ||
              finalCredits > budget.limitCredits
            )
              return yield* failure("conflict", "Verified usage exceeds its funded budget");
            yield* attempt(() =>
              tenant
                .prepare(
                  "UPDATE job_budgets SET spent_credits=? WHERE tenant_id=? AND job_id=? AND status='closed'",
                )
                .bind(finalCredits, tenantId, jobId)
                .run(),
            );
            let remaining = finalCredits;
            for (const funding of fundings) {
              const cost = Math.min(remaining, funding.amount);
              remaining -= cost;
              yield* cost > 0
                ? credits.commitInternal(funding.reservationId, cost)
                : credits.releaseInternal(funding.reservationId);
            }
            return yield* get(jobId);
          }),
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}
