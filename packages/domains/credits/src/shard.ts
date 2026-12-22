// Queries across every tenant in one database, for the maintenance jobs. Tenant code uses Credits.
import { attempt, connect, type DatabaseBinding } from "@tx-agent-kit/runtime";
import { and, eq, lt, not, notExists, sql, type SQL } from "drizzle-orm";
import { creditReservations } from "./schema";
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
        tenant_id: creditReservations.tenantId,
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
