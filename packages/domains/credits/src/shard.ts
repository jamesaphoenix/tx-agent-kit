// Queries across every tenant in one database, for the maintenance jobs. Tenant code uses Credits.
import { attempt, connect, type DatabaseBinding } from "@tx-agent-kit/runtime";
import {
  and,
  eq,
  exists,
  inArray,
  lt,
  not,
  notExists,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import { creditReservations, jobBudgets } from "./schema";
import { budgetFundings } from "./schema.internal";

/**
 * Held reservations past their expiry that nothing owns. Job budgets settle themselves, and
 * `inUse` lets the caller keep reservations another domain still relies on.
 */
export const expiredReservationRows = (
  database: DatabaseBinding,
  now: number,
  inUse: (reservation: typeof creditReservations) => SQL,
) => {
  const db = connect(database);
  return attempt(() =>
    db
      .select({
        id: creditReservations.id,
        tenantId: creditReservations.tenantId,
      })
      .from(creditReservations)
      .where(
        and(
          eq(creditReservations.state, "held"),
          lt(creditReservations.expiresAt, now),
          sql`LOWER(${creditReservations.operation}) NOT LIKE 'native:%'`,
          notExists(
            db
              .select({ found: sql`1` })
              .from(budgetFundings)
              .where(
                and(
                  eq(budgetFundings.tenantId, creditReservations.tenantId),
                  eq(budgetFundings.reservationId, creditReservations.id),
                ),
              ),
          ),
          not(inUse(creditReservations)),
        ),
      )
      .limit(100),
  );
};

/** True for a job with a held reservation, an open budget, or a closed budget whose funding is held. */
export const jobHoldsCredits = (
  database: DatabaseBinding,
  job: { readonly id: AnyColumn; readonly tenantId: AnyColumn },
) => {
  const db = connect(database);
  const held = eq(creditReservations.state, "held");
  const reservation = db
    .select({ found: sql`1` })
    .from(creditReservations)
    .where(
      and(
        eq(creditReservations.tenantId, job.tenantId),
        eq(creditReservations.id, job.id),
        held,
      ),
    );
  const openBudget = db
    .select({ found: sql`1` })
    .from(jobBudgets)
    .where(
      and(
        eq(jobBudgets.tenantId, job.tenantId),
        eq(jobBudgets.jobId, job.id),
        inArray(jobBudgets.status, ["active", "awaiting_approval"]),
      ),
    );
  const funding = db
    .select({ found: sql`1` })
    .from(budgetFundings)
    .innerJoin(
      creditReservations,
      and(
        eq(creditReservations.tenantId, budgetFundings.tenantId),
        eq(creditReservations.id, budgetFundings.reservationId),
      ),
    )
    .where(
      and(
        eq(budgetFundings.tenantId, job.tenantId),
        eq(budgetFundings.jobId, job.id),
        held,
      ),
    );
  return sql`(${exists(reservation)} OR ${exists(openBudget)} OR ${exists(funding)})`;
};
