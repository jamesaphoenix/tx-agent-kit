import { notificationQuery } from "@domains/audit";
import { completeRunQueries, dueAutomations } from "@domains/automation";
import { organizationMemberIds } from "@domains/organization";
import {
  attempt,
  connect,
  type DatabaseBinding,
  type EdgeEnv,
} from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { enabledModules } from "../platform/operation-access";

/** Run due schedules: notify each member, record the run and set the next one, in one batch. */
export const sweepAutomations = (database: DatabaseBinding, env: EdgeEnv) =>
  Effect.gen(function* () {
    if (!enabledModules(env).has("automations")) return { ran: 0 };
    const now = Date.now();
    const db = connect(database);
    const due = yield* dueAutomations(database, now);
    for (const automation of due) {
      const { tenantId } = automation;
      const runId = `${automation.id}:${automation.nextRunAt}`;
      const members = yield* organizationMemberIds(env.CONTROL_DB, tenantId);
      const [recordRun, scheduleNext] = completeRunQueries(
        db,
        automation,
        runId,
        now,
      );
      yield* attempt(() =>
        db.batch([
          recordRun,
          ...members.map(({ userId }) =>
            notificationQuery(db, {
              id: `${runId}:${userId}`,
              tenantId,
              userId,
              title: automation.name,
              createdAt: now,
            }),
          ),
          scheduleNext,
        ]),
      );
    }
    return { ran: due.length };
  });
