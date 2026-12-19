import type { DatabaseBinding } from "@tx-agent-kit/runtime";
import type { EdgeEnv } from "@tx-agent-kit/runtime";
import { attempt } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
export const sweepAutomations = (database: DatabaseBinding, env: EdgeEnv) =>
  Effect.gen(function* () {
    if (!env.ENABLED_MODULES?.split(",").includes("automations"))
      return { ran: 0 };
    const now = Date.now();
    const { results } = yield* attempt(() =>
      database
        .prepare(
          "SELECT id,tenant_id,name,next_run_at,interval_ms FROM automations WHERE enabled = TRUE AND next_run_at <= ? LIMIT 50",
        )
        .bind(now)
        .all<{
          id: string;
          tenant_id: string;
          name: string;
          next_run_at: number;
          interval_ms: number;
        }>(),
    );
    for (const row of results) {
      const id = `${row.id}:${row.next_run_at}`;
      const members = yield* attempt(() =>
        env.CONTROL_DB.prepare(
          "SELECT user_id FROM member WHERE organization_id = ? LIMIT 100",
        )
          .bind(row.tenant_id)
          .all<{
            user_id: string;
          }>(),
      );
      yield* attempt(() =>
        database.batch([
          database
            .prepare(
              "INSERT INTO automation_runs (id,tenant_id,automation_id,status,created_at) VALUES (?,?,?,'complete',?) ON CONFLICT DO NOTHING",
            )
            .bind(id, row.tenant_id, row.id, now),
          ...members.results.map((m) =>
            database
              .prepare(
                "INSERT INTO notifications (id,tenant_id,user_id,title,created_at) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING",
              )
              .bind(
                `${id}:${m.user_id}`,
                row.tenant_id,
                m.user_id,
                row.name,
                now,
              ),
          ),
          database
            .prepare(
              "UPDATE automations SET next_run_at = ? WHERE tenant_id = ? AND id = ? AND next_run_at = ?",
            )
            .bind(
              now + row.interval_ms,
              row.tenant_id,
              row.id,
              row.next_run_at,
            ),
        ]),
      );
    }
    return { ran: results.length };
  });
