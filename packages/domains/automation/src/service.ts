import { Database, attempt, required, runListQuery } from "@tx-agent-kit/runtime";
import type { ListQueryInput } from "@tx-agent-kit/query";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { AutomationListQuery, AutomationRunListQuery } from "./api";
import { automationRuns, automations } from "./schema";

export class Automations extends Context.Service<Automations>()(
  "@domains/automation/service/Automations",
  {
    make: Effect.gen(function* () {
      const { tenantId, tenantClient: db } = yield* Database;
      return {
        listPage: (
          input: ListQueryInput<typeof AutomationListQuery> = {},
        ) =>
          runListQuery(db, AutomationListQuery, input, {
            table: automations,
            where: eq(automations.tenantId, tenantId),
          }),
        create: (
          input: Pick<
            typeof automations.$inferInsert,
            "name" | "action" | "intervalMs"
          >,
        ) =>
          attempt(() =>
            db
              .insert(automations)
              .values({
                id: crypto.randomUUID(),
                tenantId,
                ...input,
                nextRunAt: Date.now() + input.intervalMs,
                createdAt: Date.now(),
              })
              .returning(),
          ).pipe(
            Effect.flatMap((rows) =>
              required(rows[0], "Automation was not created."),
            ),
          ),
        pause: (id: string, enabled: boolean) =>
          attempt(() =>
            db
              .update(automations)
              .set({ enabled, nextRunAt: Date.now() + 60000 })
              .where(
                and(eq(automations.tenantId, tenantId), eq(automations.id, id)),
              )
              .returning({ id: automations.id }),
          ).pipe(
            Effect.flatMap((rows) => required(rows[0], "Automation not found.")),
            Effect.as({ ok: true }),
          ),
        pauseAll: () =>
          attempt(() =>
            db
              .update(automations)
              .set({ enabled: false })
              .where(eq(automations.tenantId, tenantId)),
          ).pipe(Effect.asVoid),
        historyPage: (
          id: string,
          input: ListQueryInput<typeof AutomationRunListQuery> = {},
        ) =>
          runListQuery(db, AutomationRunListQuery, input, {
            table: automationRuns,
            where: and(
              eq(automationRuns.tenantId, tenantId),
              eq(automationRuns.automationId, id),
            ),
          }),
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}
