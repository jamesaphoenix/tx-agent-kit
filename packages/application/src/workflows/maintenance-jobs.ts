import { Credits, expiredReservationRows } from "@domains/credits";
import { pruneSendsQuery } from "@domains/email";
import { jobUsesReservation } from "@domains/native-jobs";
import { pruneEventQueries, waitingSinceQuery } from "@domains/outbox";
import {
  attempt,
  connect,
  type DatabaseBinding,
  type EdgeEnv,
} from "@tx-agent-kit/runtime";
import { Effect, Metric } from "effect";
import { inTenantDatabase } from "../platform/context";
import { supportedEvents } from "./event-jobs";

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
/**
 * A time and not an age: metrics are sent again until they change, and an old time still shows that
 * the worker has stopped, where an old age would look healthy.
 */
const deliveredUntil = Metric.gauge(
  "application.outbox.delivered_until_seconds",
);

/** Records the time up to which the worker has dealt with every event: now, when nothing waits. */
export const recordOutboxProgress = (
  databases: readonly DatabaseBinding[],
  now = Date.now(),
) =>
  Effect.gen(function* () {
    const rows = yield* Effect.forEach(databases, (database) =>
      attempt(() =>
        waitingSinceQuery(
          connect(database),
          [...supportedEvents, "native.job.created"],
          now,
        ),
      ),
    );
    const until = Math.min(now, ...rows.flat().map((row) => row.since));
    yield* Metric.update(deliveredUntil, Math.floor(until / 1000));
    return until;
  });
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
