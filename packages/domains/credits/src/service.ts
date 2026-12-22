import { eventRow, insertEventQuery } from "@tx-agent-kit/outbox";
import {
  sqlLeastFunction,
  sqlGreatestFunction,
  Database,
  attempt,
  authDatabaseProvider,
  failure,
  required,
  type DomainError,
} from "@tx-agent-kit/runtime";
import { Filter, type ListQueryInput } from "@tx-agent-kit/query";
import {
  defineTableListQuery,
  runListQuery,
} from "@tx-agent-kit/query/drizzle";
import { and, desc, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import {
  CreditLedgerListQuery,
  UsageRecordListQuery,
  positiveAmount,
  type BudgetRequestRecord,
  type CreditAccountRecord,
  type JobBudgetRecord,
  type LedgerEntryRecord,
  type MeteredActionPublic,
  type ReservationRecord,
  type UsageRecordItem,
} from "./api";
import {
  budgetRequests,
  creditAccounts,
  creditLedger,
  creditReservations,
  jobBudgets,
  usageRecords,
} from "./schema";
import {
  budgetFundings,
  creditReversals,
  meteredActions,
} from "./schema.internal";

type CheckDtoParity<
  Dto,
  Row extends Dto,
  Omitted extends keyof Row = never,
> = [
  Exclude<keyof Row, Omitted> extends keyof Dto ? true : never,
  keyof Dto extends Exclude<keyof Row, Omitted> ? true : never,
];
const _creditsDtoParity: [
  CheckDtoParity<CreditAccountRecord, typeof creditAccounts.$inferSelect>,
  CheckDtoParity<LedgerEntryRecord, typeof creditLedger.$inferSelect>,
  CheckDtoParity<ReservationRecord, typeof creditReservations.$inferSelect>,
  CheckDtoParity<UsageRecordItem, typeof usageRecords.$inferSelect>,
  CheckDtoParity<JobBudgetRecord, typeof jobBudgets.$inferSelect>,
  CheckDtoParity<BudgetRequestRecord, typeof budgetRequests.$inferSelect>,
  CheckDtoParity<
    MeteredActionPublic,
    typeof meteredActions.$inferSelect,
    "claimToken"
  >,
] = [
  [true, true],
  [true, true],
  [true, true],
  [true, true],
  [true, true],
  [true, true],
  [true, true],
];
void _creditsDtoParity;

const CreditLedgerTableQuery = defineTableListQuery(creditLedger, {
  name: CreditLedgerListQuery.name,
  id: creditLedger.id,
  defaultSort: CreditLedgerListQuery.defaultSort,
  sortable: {
    createdAt: creditLedger.createdAt,
    amount: creditLedger.amount,
    kind: creditLedger.kind,
    id: creditLedger.id,
  },
  filters: {
    kind: {
      column: creditLedger.kind,
      filter: Filter.enum(["grant", "reserve", "settle", "release", "refund"]),
    },
    reference: { column: creditLedger.reference, filter: Filter.text() },
    amount: { column: creditLedger.amount, filter: Filter.number() },
    createdAt: { column: creditLedger.createdAt, filter: Filter.number() },
  },
});

const UsageRecordTableQuery = defineTableListQuery(usageRecords, {
  name: UsageRecordListQuery.name,
  id: usageRecords.id,
  defaultSort: UsageRecordListQuery.defaultSort,
  sortable: {
    createdAt: usageRecords.createdAt,
    amount: usageRecords.amount,
    operation: usageRecords.operation,
    id: usageRecords.id,
  },
  filters: {
    operation: { column: usageRecords.operation, filter: Filter.text() },
    amount: { column: usageRecords.amount, filter: Filter.number() },
    createdAt: { column: usageRecords.createdAt, filter: Filter.number() },
  },
});
// Only these trigger aborts are business conflicts. Anything else (a dropped
// connection, a timeout) is transient, so callers must retry rather than give up.
const creditTriggerAborts = [
  "insufficient credits",
  "account frozen",
  "spend cap exceeded",
  "reservation requires ledger debit",
];
const batchFailure = (conflictMessage: string) => (error: DomainError) =>
  creditTriggerAborts.some((reason) => error.message.includes(reason))
    ? failure("conflict", conflictMessage)
    : failure("unavailable", "Credit ledger is unavailable; retry");

export class Credits extends Context.Service<Credits>()(
  "@tx-agent-kit/credits/service/Credits",
  {
    make: Effect.gen(function* () {
      const { tenant, tenantId, tenantClient: db } = yield* Database;
      const account = () =>
        Effect.gen(function* () {
          yield* attempt(() =>
            db
              .insert(creditAccounts)
              .values({ tenantId, createdAt: Date.now() })
              .onConflictDoNothing(),
          );
          const [row] = yield* attempt(() =>
            db
              .select()
              .from(creditAccounts)
              .where(eq(creditAccounts.tenantId, tenantId)),
          );
          return yield* required(row, "Credit account not found");
        });
      const validate = (amount: number) =>
        Effect.try({
          try: () => positiveAmount(amount),
          catch: () =>
            failure("invalid", "Credits must be positive safe integers"),
        });
      const getReservation = (id: string) =>
        attempt(() =>
          db
            .select()
            .from(creditReservations)
            .where(
              and(
                eq(creditReservations.tenantId, tenantId),
                eq(creditReservations.id, id),
              ),
            )
            .limit(1),
        ).pipe(
          Effect.flatMap((rows) => required(rows[0], "Reservation not found")),
        );
      const settle = (
        id: string,
        cost: number | null,
        options?: { readonly internal?: boolean },
      ) =>
        Effect.gen(function* () {
          const current = yield* getReservation(id);
          if (!options?.internal) {
            if (current.operation.toLowerCase().startsWith("native:")) {
              return yield* failure(
                "forbidden",
                "Native job credit reservations are managed by the system",
              );
            }
            const [funding] = yield* attempt(() =>
              db
                .select({ reservationId: budgetFundings.reservationId })
                .from(budgetFundings)
                .where(
                  and(
                    eq(budgetFundings.tenantId, tenantId),
                    eq(budgetFundings.reservationId, id),
                  ),
                )
                .limit(1),
            );
            if (funding) {
              return yield* failure(
                "forbidden",
                "Native job credit reservations are managed by the system",
              );
            }
          }
          if (cost !== null && (!Number.isSafeInteger(cost) || cost < 0))
            return yield* failure(
                "invalid",
                "Usage cost must be a non-negative safe integer",
              );
          if (current.state !== "held") {
            const expected = cost === null ? "released" : "committed";
            if (current.state !== expected)
              return yield* failure(
                  "conflict",
                  "Reservation is already finalized differently",
                );
            if (cost !== null) {
              const [usage] = yield* attempt(() =>
                db
                  .select()
                  .from(usageRecords)
                  .where(
                    and(
                      eq(usageRecords.tenantId, tenantId),
                      eq(usageRecords.reservationId, id),
                    ),
                  ),
              );
              if (usage?.amount !== cost)
                return yield* failure("conflict", "Usage retry changed its amount");
            }
            return yield* account();
          }
          const now = Date.now();
          const kind = cost === null ? "release" : "settle";
          const statements = [
            tenant
              .prepare(
                `INSERT INTO credit_ledger (id, tenant_id, reference, amount, kind, created_at)
        SELECT ?, tenant_id, ?, amount - ?, ?, ? FROM credit_reservations WHERE id = ? AND tenant_id = ? AND state = 'held'`,
              )
              .bind(
                `${tenantId}:${kind}:${id}`,
                `${kind}:${id}`,
                cost ?? 0,
                kind,
                now,
                id,
                tenantId,
              ),
          ];
          if (cost !== null)
            statements.push(
              tenant
                .prepare(
                  `INSERT INTO usage_records (id, tenant_id, reservation_id, operation, amount, created_at)
        SELECT ?, tenant_id, id, operation, ?, ? FROM credit_reservations WHERE id = ? AND tenant_id = ? AND state = 'held'`,
                )
                .bind(`${tenantId}:${id}`, cost, now, id, tenantId),
            );
          statements.push(
            tenant
              .prepare(
                `UPDATE credit_reservations SET state = ? WHERE id = ? AND tenant_id = ? AND state = 'held'`,
              )
              .bind(cost === null ? "released" : "committed", id, tenantId),
          );
          yield* attempt(() => tenant.batch(statements)).pipe(
            Effect.mapError(
              batchFailure("Credit settlement violates balance, cap or state"),
            ),
          );
          // Read back the final state to reject a racing incompatible finalization.
          const final = yield* getReservation(id);
          if (final.state !== (cost === null ? "released" : "committed"))
            return yield* failure("conflict", "Reservation finalized concurrently");
          if (cost !== null) {
            const [usage] = yield* attempt(() =>
              db
                .select()
                .from(usageRecords)
                .where(
                  and(
                    eq(usageRecords.tenantId, tenantId),
                    eq(usageRecords.reservationId, id),
                  ),
                ),
            );
            if (usage?.amount !== cost)
              return yield* failure("conflict", "Usage retry changed its amount");
          }
          return yield* account();
        });
      const reserveWithOptions = (
        id: string,
        amount: number,
        operation: string,
        ttlMs = 300000,
        options?: { readonly internal?: boolean },
      ) =>
        Effect.gen(function* () {
          if (
            !options?.internal &&
            operation.toLowerCase().startsWith("native:")
          ) {
            return yield* failure(
              "forbidden",
              "Native job credit reservations are managed by the system",
            );
          }
          yield* validate(amount);
          if (
            !id ||
            !operation ||
            !Number.isSafeInteger(ttlMs) ||
            ttlMs <= 0 ||
            ttlMs > 86400000
          )
            return yield* failure("invalid", "Invalid reservation arguments");
          yield* account();
          const now = Date.now();
          const desiredExpiresAt = now + ttlMs;
          const statements = [
            tenant
              .prepare(
                `INSERT INTO credit_ledger (id, tenant_id, reference, amount, kind, created_at) VALUES (?, ?, ?, ?, 'reserve', ?) ON CONFLICT DO NOTHING`,
              )
              .bind(
                `${tenantId}:reserve:${id}`,
                tenantId,
                `reserve:${id}`,
                -amount,
                now,
              ),
            tenant
              .prepare(
                `INSERT INTO credit_reservations (id, tenant_id, amount, operation, state, expires_at, created_at) VALUES (?, ?, ?, ?, 'held', ?, ?) ON CONFLICT DO NOTHING`,
              )
              .bind(id, tenantId, amount, operation, desiredExpiresAt, now),
          ];
          if (options?.internal) {
            statements.push(
              tenant
                .prepare(
                  `UPDATE credit_reservations SET expires_at = ? WHERE id = ? AND tenant_id = ? AND amount = ? AND operation = ? AND state = 'held' AND expires_at < ?`,
                )
                .bind(
                  desiredExpiresAt,
                  id,
                  tenantId,
                  amount,
                  operation,
                  desiredExpiresAt,
                ),
            );
          }
          yield* attempt(() => tenant.batch(statements)).pipe(
            Effect.mapError(
              batchFailure("Insufficient credits, frozen account or spend cap"),
            ),
          );
          const row = yield* getReservation(id);
          if (
            row.amount !== amount ||
            row.operation !== operation ||
            row.state !== "held"
          )
            return yield* failure(
              "conflict",
              "Reservation retry changed arguments or state",
            );
          if (options?.internal) {
            if (row.expiresAt < desiredExpiresAt)
              return yield* failure(
                "conflict",
                "Reservation expiry could not satisfy requested TTL",
              );
          } else if (
            row.expiresAt <= now ||
            row.expiresAt - row.createdAt < ttlMs
          ) {
            return yield* failure(
              "conflict",
              "Reservation expiry is shorter than requested TTL",
            );
          }
          return row;
        });
      return {
        account,
        findAccount: () =>
          attempt(() =>
            db
              .select({
                balance: creditAccounts.balance,
                frozen: creditAccounts.frozen,
              })
              .from(creditAccounts)
              .where(eq(creditAccounts.tenantId, tenantId))
              .limit(1),
          ).pipe(Effect.map((rows) => rows[0] ?? null)),
        grant: (reference: string, amount: number) =>
          Effect.gen(function* () {
            yield* validate(amount);
            yield* account();
            const event = yield* eventRow(
              tenantId,
              "billing.credits_purchased",
              { amount },
              `${tenantId}:grant:${reference}`,
            );
            yield* attempt(() =>
              db.batch([
                db
                  .insert(creditLedger)
                  .values({
                    id: `${tenantId}:grant:${reference}`,
                    tenantId,
                    reference: `grant:${reference}`,
                    amount,
                    kind: "grant",
                    createdAt: Date.now(),
                  })
                  .onConflictDoNothing(),
                insertEventQuery(db, event, { onConflictDoNothing: true }),
              ]),
            );
            const [entry] = yield* attempt(() =>
              db
                .select()
                .from(creditLedger)
                .where(
                  and(
                    eq(creditLedger.tenantId, tenantId),
                    eq(creditLedger.reference, `grant:${reference}`),
                  ),
                ),
            );
            if (entry?.amount !== amount)
              return yield* failure("conflict", "Credit grant retry changed its amount");
            return { account: yield* account(), eventId: event.id };
          }),
        refund: (id: string, reference: string, target: number) =>
          Effect.gen(function* () {
            if (
              !id ||
              !reference ||
              !Number.isSafeInteger(target) ||
              target < 0
            )
              return yield* failure("invalid", "Invalid cumulative credit refund");
            const now = Date.now();
            yield* account();
            yield* attempt(() =>
              tenant.batch([
                tenant
                  .prepare(
                    `INSERT INTO credit_reversals (id,tenant_id,purchase_reference,entitlement,debited,created_at)
    SELECT ?,?, ?, ${sqlGreatestFunction}(0,? - COALESCE((SELECT SUM(entitlement) FROM credit_reversals WHERE tenant_id = ? AND purchase_reference = ?),0)),
    ${sqlLeastFunction}(balance,${sqlGreatestFunction}(0,? - COALESCE((SELECT SUM(entitlement) FROM credit_reversals WHERE tenant_id = ? AND purchase_reference = ?),0))),?
    FROM credit_accounts WHERE tenant_id = ? ON CONFLICT DO NOTHING`,
                  )
                  .bind(
                    id,
                    tenantId,
                    reference,
                    target,
                    tenantId,
                    reference,
                    target,
                    tenantId,
                    reference,
                    now,
                    tenantId,
                  ),
                tenant
                  .prepare(
                    `INSERT INTO credit_ledger (id,tenant_id,reference,amount,kind,created_at) SELECT id,tenant_id,id,-debited,'refund',created_at FROM credit_reversals WHERE id = ? AND tenant_id = ? ON CONFLICT DO NOTHING`,
                  )
                  .bind(id, tenantId),
                tenant
                  .prepare(
                    `UPDATE credit_accounts SET frozen = TRUE WHERE tenant_id = ? AND EXISTS (SELECT 1 FROM credit_reversals WHERE tenant_id = ? AND entitlement > debited)`,
                  )
                  .bind(tenantId, tenantId),
              ]),
            );
            return yield* account();
          }),
        reserve: (
          id: string,
          amount: number,
          operation: string,
          ttlMs = 300000,
        ) => reserveWithOptions(id, amount, operation, ttlMs),
        reserveInternal: (
          id: string,
          amount: number,
          operation: string,
          ttlMs = 300000,
        ) =>
          reserveWithOptions(id, amount, operation, ttlMs, { internal: true }),
        commit: (id: string, cost: number) => settle(id, cost),
        release: (id: string) => settle(id, null),
        commitInternal: (id: string, cost: number) =>
          settle(id, cost, { internal: true }),
        releaseInternal: (id: string) => settle(id, null, { internal: true }),
        releaseExpiredInternal: (id: string, now = Date.now()) =>
          Effect.gen(function* () {
            const results = yield* attempt(() =>
              tenant.batch([
                tenant
                  .prepare(
                    `INSERT INTO credit_ledger (id, tenant_id, reference, amount, kind, created_at)
        SELECT ?, tenant_id, ?, amount, 'release', ?
        FROM credit_reservations
        WHERE id = ? AND tenant_id = ?
          AND state = 'held'
          AND expires_at < ?
          AND LOWER(operation) NOT LIKE 'native:%'
          AND NOT EXISTS (SELECT 1 FROM budget_fundings WHERE budget_fundings.tenant_id = credit_reservations.tenant_id AND budget_fundings.reservation_id = credit_reservations.id)
          AND NOT EXISTS (SELECT 1 FROM native_jobs WHERE native_jobs.tenant_id = credit_reservations.tenant_id AND native_jobs.id = credit_reservations.id AND native_jobs.status IN ('requested', 'ready', 'awaiting_approval', 'succeeded'))
        ON CONFLICT DO NOTHING`,
                  )
                  .bind(
                    `${tenantId}:release:${id}`,
                    `release:${id}`,
                    now,
                    id,
                    tenantId,
                    now,
                  ),
                tenant
                  .prepare(
                    `UPDATE credit_reservations
        SET state = 'released'
        WHERE id = ? AND tenant_id = ?
          AND state = 'held'
          AND expires_at < ?
          AND LOWER(operation) NOT LIKE 'native:%'
          AND NOT EXISTS (SELECT 1 FROM budget_fundings WHERE budget_fundings.tenant_id = credit_reservations.tenant_id AND budget_fundings.reservation_id = credit_reservations.id)
          AND NOT EXISTS (SELECT 1 FROM native_jobs WHERE native_jobs.tenant_id = credit_reservations.tenant_id AND native_jobs.id = credit_reservations.id AND native_jobs.status IN ('requested', 'ready', 'awaiting_approval', 'succeeded'))`,
                  )
                  .bind(id, tenantId, now),
              ]),
            );
            const changes = results[1]?.meta?.changes ?? 0;
            return { released: changes > 0 };
          }),
        ledger: () =>
          attempt(() =>
            db
              .select()
              .from(creditLedger)
              .where(eq(creditLedger.tenantId, tenantId))
              .orderBy(desc(creditLedger.createdAt))
              .limit(100),
          ),
        ledgerPage: (
          input: ListQueryInput<typeof CreditLedgerListQuery> = {},
        ) =>
          runListQuery(db, creditLedger, CreditLedgerTableQuery, input, {
            scopeKey: `tenant:${tenantId}`,
            where: [eq(creditLedger.tenantId, tenantId)],
            dialect: authDatabaseProvider,
          }).pipe(
            Effect.mapError((err) =>
              err._tag === "QueryError"
                ? failure("invalid", err.message)
                : failure("unavailable", err.message),
            ),
          ),
        usage: () =>
          attempt(() =>
            db
              .select()
              .from(usageRecords)
              .where(eq(usageRecords.tenantId, tenantId))
              .orderBy(desc(usageRecords.createdAt))
              .limit(100),
          ),
        usagePage: (
          input: ListQueryInput<typeof UsageRecordListQuery> = {},
        ) =>
          runListQuery(db, usageRecords, UsageRecordTableQuery, input, {
            scopeKey: `tenant:${tenantId}`,
            where: [eq(usageRecords.tenantId, tenantId)],
            dialect: authDatabaseProvider,
          }).pipe(
            Effect.mapError((err) =>
              err._tag === "QueryError"
                ? failure("invalid", err.message)
                : failure("unavailable", err.message),
            ),
          ),
        freeze: (frozen: boolean) =>
          attempt(() =>
            db
              .update(creditAccounts)
              .set({ frozen })
              .where(eq(creditAccounts.tenantId, tenantId)),
          ),
        syncFreezeState: (hasOpenDispute: boolean) =>
          Effect.gen(function* () {
            const debt = yield* attempt(() =>
              db
                .select({
                  entitlement: creditReversals.entitlement,
                  debited: creditReversals.debited,
                })
                .from(creditReversals)
                .where(eq(creditReversals.tenantId, tenantId)),
            );
            const frozen =
              hasOpenDispute || debt.some((r) => r.entitlement > r.debited);
            yield* attempt(() =>
              db
                .update(creditAccounts)
                .set({ frozen })
                .where(eq(creditAccounts.tenantId, tenantId)),
            );
            return { frozen };
          }),
        setSpendCap: (spendCap: number | null) =>
          Effect.gen(function* () {
            if (spendCap !== null) yield* validate(spendCap);
            yield* account();
            yield* attempt(() =>
              db
                .update(creditAccounts)
                .set({ spendCap })
                .where(eq(creditAccounts.tenantId, tenantId)),
            );
            return yield* account();
          }),
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}
