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
  sql,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";
import { nativeJobs } from "./schema";

const OPEN = ["requested", "ready", "awaiting_approval"] as const;

const jobIs = (
  database: DatabaseBinding,
  job: { readonly id: SQLWrapper; readonly tenantId: SQLWrapper },
  status: SQL,
) =>
  exists(
    connect(database)
      .select({ found: sql`1` })
      .from(nativeJobs)
      .where(
        and(
          eq(nativeJobs.tenantId, job.tenantId),
          eq(nativeJobs.id, job.id),
          status,
        ),
      ),
  );

/** True for a reservation whose job is still open or was paid for by it. */
export const jobUsesReservation = (
  database: DatabaseBinding,
  reservation: { readonly id: SQLWrapper; readonly tenantId: SQLWrapper },
) =>
  jobIs(
    database,
    reservation,
    inArray(nativeJobs.status, [...OPEN, "succeeded"]),
  );

export const jobHasEnded = (
  database: DatabaseBinding,
  job: { readonly id: SQLWrapper; readonly tenantId: SQLWrapper },
) => jobIs(database, job, notInArray(nativeJobs.status, [...OPEN]));

/** Jobs that are still open after their deadline. */
export const overdueJobRows = (database: DatabaseBinding, now: number) =>
  attempt(() =>
    connect(database)
      .select({ id: nativeJobs.id, tenantId: nativeJobs.tenantId })
      .from(nativeJobs)
      .where(
        and(
          inArray(nativeJobs.status, [...OPEN]),
          lte(nativeJobs.deadlineAt, now),
        ),
      )
      .orderBy(asc(nativeJobs.deadlineAt))
      .limit(50),
  );
