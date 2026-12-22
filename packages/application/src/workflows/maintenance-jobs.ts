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
import { workerEvents } from "./outbox-jobs";

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Gives back credits that were held for work nobody finished. One organization's failure does not
 * keep the others waiting, but the sweep fails at the end, so that a lasting problem is noticed.
 */
export const releaseExpiredReservations = (
  database: DatabaseBinding,
  env: EdgeEnv,
) =>
  Effect.gen(function* () {
    const now = Date.now();
    const expired = yield* expiredReservationRows(database, now, (reservation) =>
      jobUsesReservation(database, reservation),
    );
    const outcomes = yield* Effect.validate(expired, (row) =>
      inTenantDatabase(
        env,
        database,
        row.tenantId,
        Credits.use((credits) => credits.releaseExpiredInternal(row.id, now)),
        Credits.Live,
      ),
    ).pipe(Effect.mapError(([first]) => first));
    return { released: outcomes.filter(({ released }) => released).length };
  });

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
        waitingSinceQuery(connect(database), workerEvents, now),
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
