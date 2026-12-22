// Queries across every tenant in one database, for the maintenance jobs. Tenant code uses NativeJobs.
import { attempt, connect, type DatabaseBinding } from "@tx-agent-kit/runtime";
import {
  and,
  asc,
  eq,
  exists,
  inArray,
  lte,
  notInArray,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import { nativeJobs } from "./schema";

const OPEN = ["requested", "ready", "awaiting_approval"] as const;

/** True for a reservation whose job is still open or was paid for by it. */
export const jobUsesReservation = (
  database: DatabaseBinding,
  reservation: { readonly id: AnyColumn; readonly tenantId: AnyColumn },
) =>
  exists(
    connect(database)
      .select({ found: sql`1` })
      .from(nativeJobs)
      .where(
        and(
          eq(nativeJobs.tenantId, reservation.tenantId),
          eq(nativeJobs.id, reservation.id),
          inArray(nativeJobs.status, [...OPEN, "succeeded"]),
        ),
      ),
  );

/**
 * Jobs left to settle: open ones past their deadline, and finished ones that still hold credits,
 * which `holdsCredits` decides.
 */
export const unsettledJobRows = (
  database: DatabaseBinding,
  now: number,
  holdsCredits: (job: typeof nativeJobs) => SQL,
) =>
  attempt(() =>
    connect(database)
      .select({ id: nativeJobs.id, tenantId: nativeJobs.tenantId })
      .from(nativeJobs)
      .where(
        or(
          and(
            inArray(nativeJobs.status, [...OPEN]),
            lte(nativeJobs.deadlineAt, now),
          ),
          and(
            notInArray(nativeJobs.status, [...OPEN]),
            holdsCredits(nativeJobs),
          ),
        ),
      )
      .orderBy(asc(nativeJobs.deadlineAt))
      .limit(50),
  );
