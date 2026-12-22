import { connect, type DatabaseBinding } from "@tx-agent-kit/runtime";
import { and, eq, exists, inArray, sql, type AnyColumn } from "drizzle-orm";
import { nativeJobs } from "./schema";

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
          inArray(nativeJobs.status, [
            "requested",
            "ready",
            "awaiting_approval",
            "succeeded",
          ]),
        ),
      ),
  );
