// Queries across every tenant in one database, for the schedule sweep. Tenant code uses Automations.
import {
  attempt,
  connect,
  type DatabaseBinding,
  type DatabaseClient,
} from "@tx-agent-kit/runtime";
import { and, eq, lte } from "drizzle-orm";
import { automationRuns, automations } from "./schema";

type Automation = typeof automations.$inferSelect;

export const dueAutomations = (database: DatabaseBinding, now: number) =>
  attempt(() =>
    connect(database)
      .select()
      .from(automations)
      .where(and(eq(automations.enabled, true), lte(automations.nextRunAt, now)))
      .limit(50),
  );

/** Records one run and schedules the next. A repeat of the same run changes nothing. */
export const completeRunQueries = (
  db: DatabaseClient,
  automation: Automation,
  runId: string,
  now: number,
) =>
  [
    db
      .insert(automationRuns)
      .values({
        id: runId,
        tenantId: automation.tenantId,
        automationId: automation.id,
        status: "complete",
        createdAt: now,
      })
      .onConflictDoNothing(),
    db
      .update(automations)
      .set({ nextRunAt: now + automation.intervalMs })
      .where(
        and(
          eq(automations.tenantId, automation.tenantId),
          eq(automations.id, automation.id),
          eq(automations.nextRunAt, automation.nextRunAt),
        ),
      ),
  ] as const;
