import { Credits, expiredReservationRows } from "@tx-agent-kit/credits";
import { pruneSendsQuery } from "@tx-agent-kit/email";
import { jobUsesReservation } from "@tx-agent-kit/native-jobs";
import { pruneEventQueries } from "@tx-agent-kit/outbox";
import {
  attempt,
  connect,
  type DatabaseBinding,
  type EdgeEnv,
} from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { inTenantDatabase } from "../platform/context";

const DAY_MS = 24 * 60 * 60 * 1000;
export const expiredReservations = (database: DatabaseBinding) =>
  expiredReservationRows(database, Date.now(), (reservation) =>
    jobUsesReservation(database, reservation),
  );
export function releaseExpiredReservation(
  database: DatabaseBinding,
  env: EdgeEnv,
  row: {
    id: string;
    tenant_id: string;
  },
) {
  const now = Date.now();
  return inTenantDatabase(
    env,
    database,
    row.tenant_id,
    Effect.flatMap(Credits, (s) => s.releaseExpiredInternal(row.id, now)).pipe(
      Effect.catchTag("DomainError", (error) =>
        error.code === "conflict" ? Effect.succeed(null) : Effect.fail(error),
      ),
    ),
    Credits.Live,
  );
}
export function pruneTransientRecords(database: DatabaseBinding) {
  const db = connect(database);
  const now = Date.now();
  return attempt(() =>
    db.batch([
      ...pruneEventQueries(db, now - 30 * DAY_MS),
      pruneSendsQuery(db, now - 90 * DAY_MS),
    ]),
  ).pipe(Effect.as({ ok: true }));
}
