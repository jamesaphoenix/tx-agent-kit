import { eventRow, insertEventQuery } from "@domains/outbox";
import {
  sqlLeastFunction,
  sqlGreatestFunction,
  Database,
  attempt,
  failure,
  required,
  type DomainError,
  runListQuery,
} from "@tx-agent-kit/runtime";
import type { ListQueryInput } from "@tx-agent-kit/query";
import { and, eq, sum } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import {
  CreditLedgerListQuery,
  UsageRecordListQuery,
  positiveAmount,
} from "./api";
import {
  creditAccounts,
  creditLedger,
  creditReservations,
  usageRecords,
} from "./schema";
import { budgetFundings } from "./schema.internal";

// Only these trigger aborts are business conflicts. Anything else (a dropped
// connection, a timeout) is transient, so callers must retry rather than give up.
const creditTriggerAborts = [
  "insufficient credits",
  "account frozen",
  "spend cap exceeded",
  "reservation requires ledger debit",
];
const batchFailure = (conflictMessage: string) => (error: DomainError) => {
  const { cause } = error;
  return cause instanceof Error &&
    creditTriggerAborts.some((reason) => cause.message.includes(reason))
    ? failure("conflict", conflictMessage)
    : error;
};

/** Credits of an account that were refunded after they had been used. */
const debt = `COALESCE((SELECT SUM(entitlement) - SUM(debited) FROM credit_reversals WHERE credit_reversals.tenant_id = credit_accounts.tenant_id), 0)`;

export class Credits extends Context.Service<Credits>()(
  "@domains/credits/service/Credits",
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
          catch: (error) =>
            failure("invalid", "Credits must be positive safe integers", error),
        });
      /** Takes what a reversal debits off the balance. */
      const debitReversal = (id: string) =>
        tenant
          .prepare(
            `INSERT INTO credit_ledger (id,tenant_id,reference,amount,kind,created_at) SELECT id,tenant_id,id,-debited,'refund',created_at FROM credit_reversals WHERE id = ? AND tenant_id = ? ON CONFLICT DO NOTHING`,
          )
          .bind(id, tenantId);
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
      const assertExternallyManageable = (
        id: string,
        operation: string,
        internal: boolean,
      ) =>
        Effect.gen(function* () {
          if (internal) return;
          if (operation.toLowerCase().startsWith("native:")) {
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
        });

      const verifyRecordedUsage = (id: string, cost: number | null) =>
        Effect.gen(function* () {
          if (cost === null) return;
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
        });

      const settleStatements = (id: string, cost: number | null, now: number) => {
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
        if (cost !== null) {
          statements.push(
            tenant
              .prepare(
                `INSERT INTO usage_records (id, tenant_id, reservation_id, operation, amount, created_at)
        SELECT ?, tenant_id, id, operation, ?, ? FROM credit_reservations WHERE id = ? AND tenant_id = ? AND state = 'held'`,
              )
              .bind(`${tenantId}:${id}`, cost, now, id, tenantId),
          );
        }
        statements.push(
          tenant
            .prepare(
              `UPDATE credit_reservations SET state = ? WHERE id = ? AND tenant_id = ? AND state = 'held'`,
            )
            .bind(cost === null ? "released" : "committed", id, tenantId),
        );
        return statements;
      };

      const settle = (
        id: string,
        cost: number | null,
        options?: { readonly internal?: boolean },
      ) =>
        Effect.gen(function* () {
          const current = yield* getReservation(id);
          yield* assertExternallyManageable(
            id,
            current.operation,
            options?.internal ?? false,
          );
          if (cost !== null && (!Number.isSafeInteger(cost) || cost < 0))
            return yield* failure(
              "invalid",
              "Usage cost must be a non-negative safe integer",
            );
          const expectedState = cost === null ? "released" : "committed";
          if (current.state !== "held") {
            if (current.state !== expectedState)
              return yield* failure(
                "conflict",
                "Reservation is already finalized differently",
              );
            yield* verifyRecordedUsage(id, cost);
            return yield* account();
          }
          const statements = settleStatements(id, cost, Date.now());
          yield* attempt(() => tenant.batch(statements)).pipe(
            Effect.mapError(
              batchFailure("Credit settlement violates balance, cap or state"),
            ),
          );
          // Read back the final state to reject a racing incompatible finalization.
          const final = yield* getReservation(id);
          if (final.state !== expectedState)
            return yield* failure("conflict", "Reservation finalized concurrently");
          yield* verifyRecordedUsage(id, cost);
          return yield* account();
        });

      const validateReservationRequest = (input: {
        readonly id: string;
        readonly amount: number;
        readonly operation: string;
        readonly ttlMs: number;
        readonly internal: boolean;
      }) =>
        Effect.gen(function* () {
          if (
            !input.internal &&
            input.operation.toLowerCase().startsWith("native:")
          ) {
            return yield* failure(
              "forbidden",
              "Native job credit reservations are managed by the system",
            );
          }
          yield* validate(input.amount);
          const validTtl =
            Number.isSafeInteger(input.ttlMs) &&
            input.ttlMs > 0 &&
            input.ttlMs <= 86400000;
          if (!input.id || !input.operation || !validTtl)
            return yield* failure("invalid", "Invalid reservation arguments");
        });

      const verifyReservationExpiry = (
        row: typeof creditReservations.$inferSelect,
        input: {
          readonly ttlMs: number;
          readonly internal: boolean;
          readonly now: number;
          readonly desiredExpiresAt: number;
        },
      ) => {
        if (input.internal) {
          return row.expiresAt < input.desiredExpiresAt
            ? failure(
                "conflict",
                "Reservation expiry could not satisfy requested TTL",
              )
            : Effect.void;
        }
        return row.expiresAt <= input.now ||
          row.expiresAt - row.createdAt < input.ttlMs
          ? failure("conflict", "Reservation expiry is shorter than requested TTL")
          : Effect.void;
      };

      const reserveWithOptions = (input: {
        readonly id: string;
        readonly amount: number;
        readonly operation: string;
        readonly ttlMs: number;
        readonly internal: boolean;
      }) =>
        Effect.gen(function* () {
          yield* validateReservationRequest(input);
          yield* account();
          const now = Date.now();
          const desiredExpiresAt = now + input.ttlMs;
          const statements = [
            tenant
              .prepare(
                `INSERT INTO credit_ledger (id, tenant_id, reference, amount, kind, created_at) VALUES (?, ?, ?, ?, 'reserve', ?) ON CONFLICT DO NOTHING`,
              )
              .bind(
                `${tenantId}:reserve:${input.id}`,
                tenantId,
                `reserve:${input.id}`,
                -input.amount,
                now,
              ),
            tenant
              .prepare(
                `INSERT INTO credit_reservations (id, tenant_id, amount, operation, state, expires_at, created_at) VALUES (?, ?, ?, ?, 'held', ?, ?) ON CONFLICT DO NOTHING`,
              )
              .bind(
                input.id,
                tenantId,
                input.amount,
                input.operation,
                desiredExpiresAt,
                now,
              ),
          ];
          if (input.internal) {
            statements.push(
              tenant
                .prepare(
                  `UPDATE credit_reservations SET expires_at = ? WHERE id = ? AND tenant_id = ? AND amount = ? AND operation = ? AND state = 'held' AND expires_at < ?`,
                )
                .bind(
                  desiredExpiresAt,
                  input.id,
                  tenantId,
                  input.amount,
                  input.operation,
                  desiredExpiresAt,
                ),
            );
          }
          yield* attempt(() => tenant.batch(statements)).pipe(
            Effect.mapError(
              batchFailure("Insufficient credits, frozen account or spend cap"),
            ),
          );
          const row = yield* getReservation(input.id);
          if (
            row.amount !== input.amount ||
            row.operation !== input.operation ||
            row.state !== "held"
          )
            return yield* failure(
              "conflict",
              "Reservation retry changed arguments or state",
            );
          yield* verifyReservationExpiry(row, {
            ttlMs: input.ttlMs,
            internal: input.internal,
            now,
            desiredExpiresAt,
          });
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
                debitReversal(id),
                tenant
                  .prepare(
                    `UPDATE credit_accounts SET frozen = TRUE WHERE tenant_id = ? AND ${debt} > 0`,
                  )
                  .bind(tenantId),
              ]),
            );
            return yield* account();
          }),
        reserve: (
          id: string,
          amount: number,
          operation: string,
          ttlMs = 300000,
        ) => reserveWithOptions({ id, amount, operation, ttlMs, internal: false }),
        reserveInternal: (
          id: string,
          amount: number,
          operation: string,
          ttlMs = 300000,
        ) => reserveWithOptions({ id, amount, operation, ttlMs, internal: true }),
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
        ledgerPage: (
          input: ListQueryInput<typeof CreditLedgerListQuery> = {},
        ) =>
          runListQuery(db, CreditLedgerListQuery, input, {
            table: creditLedger,
            where: eq(creditLedger.tenantId, tenantId),
          }),
        usagePage: (
          input: ListQueryInput<typeof UsageRecordListQuery> = {},
        ) =>
          runListQuery(db, UsageRecordListQuery, input, {
            table: usageRecords,
            where: eq(usageRecords.tenantId, tenantId),
          }),
        /** All credits this organization ever used. */
        usedCredits: () =>
          attempt(() =>
            db
              .select({ total: sum(usageRecords.amount).mapWith(Number) })
              .from(usageRecords)
              .where(eq(usageRecords.tenantId, tenantId)),
          ).pipe(Effect.map(([row]) => row?.total ?? 0)),
        /** Pays off the debt from the balance. A rest of it, or a disputed payment, freezes the account. */
        settleDebt: (hasOpenDispute: boolean) =>
          Effect.suspend(() => {
            const id = `${tenantId}:debt:${crypto.randomUUID()}`;
            const frozen = hasOpenDispute ? "TRUE" : `(${debt} > 0)`;
            return attempt(() =>
              tenant.batch([
                tenant
                  .prepare(
                    `INSERT INTO credit_reversals (id,tenant_id,purchase_reference,entitlement,debited,created_at)
    SELECT ?,tenant_id,'debt',0,${sqlLeastFunction}(balance,${debt}),? FROM credit_accounts WHERE tenant_id = ? AND balance > 0 AND ${debt} > 0`,
                  )
                  .bind(id, Date.now(), tenantId),
                debitReversal(id),
                tenant
                  .prepare(
                    `UPDATE credit_accounts SET frozen = ${frozen} WHERE tenant_id = ?`,
                  )
                  .bind(tenantId),
              ]),
            );
          }).pipe(Effect.asVoid),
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
