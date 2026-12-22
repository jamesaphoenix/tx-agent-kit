import type { DatabaseBinding } from "@tx-agent-kit/runtime";
import { Credits } from "@tx-agent-kit/credits";
import { attempt, type EdgeEnv } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { inTenantDatabase } from "./context";
export function enqueuePendingEvents(
  database: DatabaseBinding,
  env: EdgeEnv,
  databaseId: string,
) {
  return Effect.gen(function* () {
    const { results } = yield* attempt(() =>
      database
        .prepare(
          "SELECT id, tenant_id FROM domain_events WHERE published_at IS NULL AND type NOT IN ('native.requested','native.resumed','native.cancelled','native.completed') AND created_at < ? ORDER BY created_at LIMIT 50",
        )
        .bind(Date.now() - 60000)
        .all<{
          id: string;
          tenant_id: string;
        }>(),
    );
    for (const row of results)
      yield* attempt(() =>
        env.JOBS.send({
          eventId: row.id,
          tenantId: row.tenant_id,
          databaseId,
        }),
      );
    const dispatch = env.NATIVE_DISPATCH;
    if (
      env.TEMPORAL_ENABLED === "true" &&
      env.NATIVE_TRANSPORT === "queue" &&
      dispatch
    ) {
      const native = yield* attempt(() =>
        database
          .prepare(
            "SELECT e.id,e.tenant_id FROM domain_events e LEFT JOIN event_deliveries d ON d.event_id=e.id AND d.tenant_id=e.tenant_id AND d.consumer='temporal' WHERE e.type IN ('native.requested','native.resumed','native.cancelled','native.completed') AND (d.status IS NULL OR d.status='pending') AND e.created_at < ? ORDER BY e.created_at LIMIT 50",
          )
          .bind(Date.now() - 60000)
          .all<{ id: string; tenant_id: string }>(),
      );
      for (const row of native.results)
        yield* attempt(() =>
          dispatch.send({
            eventId: row.id,
            tenantId: row.tenant_id,
            databaseId,
          }),
        );
    }
    return results.length;
  });
}
export function expiredReservations(database: DatabaseBinding) {
  return Effect.gen(function* () {
    return (yield* attempt(() =>
      database
        .prepare(
          "SELECT id,tenant_id FROM credit_reservations r WHERE state = 'held' AND expires_at < ? AND LOWER(r.operation) NOT LIKE 'native:%' AND NOT EXISTS(SELECT 1 FROM budget_fundings f WHERE f.tenant_id=r.tenant_id AND f.reservation_id=r.id) AND NOT EXISTS(SELECT 1 FROM native_jobs j WHERE j.tenant_id=r.tenant_id AND j.id=r.id AND j.status IN ('requested','ready','awaiting_approval','succeeded')) LIMIT 100",
        )
        .bind(Date.now())
        .all<{
          id: string;
          tenant_id: string;
        }>(),
    )).results;
  });
}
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
  return Effect.gen(function* () {
    const now = Date.now();
    yield* attempt(() =>
      database.batch([
        database
          .prepare(
            "DELETE FROM domain_events WHERE type IN ('native.requested','native.resumed','native.cancelled','native.completed') AND EXISTS (SELECT 1 FROM event_deliveries WHERE event_deliveries.event_id = domain_events.id AND event_deliveries.tenant_id = domain_events.tenant_id AND event_deliveries.consumer='temporal' AND event_deliveries.status='accepted' AND event_deliveries.accepted_at < ?)",
          )
          .bind(now - 30 * 86400000),
        database
          .prepare(
            "DELETE FROM event_deliveries WHERE status='accepted' AND accepted_at < ?",
          )
          .bind(now - 30 * 86400000),
        database
          .prepare(
            "DELETE FROM domain_events WHERE published_at IS NOT NULL AND published_at < ? AND type NOT IN ('native.requested','native.resumed','native.cancelled','native.completed')",
          )
          .bind(now - 30 * 86400000),
        database
          .prepare(
            "DELETE FROM email_sends WHERE status != 'pending' AND created_at < ?",
          )
          .bind(now - 90 * 86400000),
      ]),
    );
    return { ok: true };
  });
}
