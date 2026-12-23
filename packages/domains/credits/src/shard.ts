// Queries across every tenant in one database, for the maintenance jobs. Tenant code uses Credits.
import { attempt, connect, type DatabaseBinding } from "@tx-agent-kit/runtime";
import {
  and,
  eq,
  lt,
  not,
  notExists,
  sql,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";
import { creditReservations, meteredActions } from "./schema";
import { budgetFundings } from "./schema.internal";

const forNativeJob = sql`LOWER(${creditReservations.operation}) LIKE 'native:%'`;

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
          not(forNativeJob),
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

/**
 * Jobs that still hold credits although they are over, which `hasEnded` decides. One with an
 * interrupted paid call is left out: it waits until somebody has priced that call.
 */
export const endedJobRows = (
  database: DatabaseBinding,
  hasEnded: (job: {
    readonly id: SQLWrapper;
    readonly tenantId: SQLWrapper;
  }) => SQL,
) => {
  const db = connect(database);
  const { tenantId } = creditReservations;
  // A budget's holds have a funding that names the job. Any other hold has the job's own ID.
  const id = sql<string>`COALESCE(${budgetFundings.jobId}, ${creditReservations.id})`;
  return attempt(() =>
    db
      .selectDistinct({ id: id.as("job_id"), tenantId })
      .from(creditReservations)
      .leftJoin(
        budgetFundings,
        and(
          eq(budgetFundings.tenantId, tenantId),
          eq(budgetFundings.reservationId, creditReservations.id),
        ),
      )
      .where(
        and(
          eq(creditReservations.state, "held"),
          forNativeJob,
          hasEnded({ id, tenantId }),
          notExists(
            db
              .select({ found: sql`1` })
              .from(meteredActions)
              .where(
                and(
                  eq(meteredActions.tenantId, tenantId),
                  eq(meteredActions.jobId, id),
                  eq(meteredActions.state, "uncertain"),
                ),
              ),
          ),
        ),
      )
      .limit(50),
  );
};
