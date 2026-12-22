import {
  Database,
  attempt,
  authDatabaseProvider,
  failure,
  required,
} from "@tx-agent-kit/runtime";
import { Filter, type ListQueryInput } from "@tx-agent-kit/query";
import {
  defineTableListQuery,
  runListQuery,
} from "@tx-agent-kit/query/drizzle";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import {
  AutomationListQuery,
  AutomationRunListQuery,
  type AutomationRecord,
  type AutomationRunRecord,
} from "./api";
import { automationRuns, automations } from "./schema";

type CheckDtoParity<Dto, Row extends Dto> = [
  keyof Row extends keyof Dto ? true : never,
  keyof Dto extends keyof Row ? true : never,
];
const _automationDtoParity: [
  CheckDtoParity<AutomationRecord, typeof automations.$inferSelect>,
  CheckDtoParity<AutomationRunRecord, typeof automationRuns.$inferSelect>,
] = [
  [true, true],
  [true, true],
];
void _automationDtoParity;

const AutomationTableQuery = defineTableListQuery(automations, {
  name: AutomationListQuery.name,
  id: automations.id,
  defaultSort: AutomationListQuery.defaultSort,
  sortable: {
    createdAt: automations.createdAt,
    nextRunAt: automations.nextRunAt,
    name: automations.name,
    id: automations.id,
  },
  filters: {
    enabled: { column: automations.enabled, filter: Filter.boolean() },
    action: {
      column: automations.action,
      filter: Filter.enum(["notification"]),
    },
    name: { column: automations.name, filter: Filter.text() },
  },
});

const AutomationRunTableQuery = defineTableListQuery(automationRuns, {
  name: AutomationRunListQuery.name,
  id: automationRuns.id,
  defaultSort: AutomationRunListQuery.defaultSort,
  sortable: {
    createdAt: automationRuns.createdAt,
    id: automationRuns.id,
  },
  filters: {
    status: { column: automationRuns.status, filter: Filter.text() },
  },
});

export class Automations extends Context.Service<Automations>()(
  "@domains/automation/service/Automations",
  {
    make: Effect.gen(function* () {
      const { tenantId, tenantClient: db } = yield* Database;
      return {
        list: () =>
          attempt(() =>
            db
              .select()
              .from(automations)
              .where(eq(automations.tenantId, tenantId)),
          ),
        listPage: (
          input: ListQueryInput<typeof AutomationListQuery> = {},
        ) =>
          runListQuery(db, automations, AutomationTableQuery, input, {
            scopeKey: `tenant:${tenantId}`,
            where: [eq(automations.tenantId, tenantId)],
            dialect: authDatabaseProvider,
          }).pipe(
            Effect.mapError((err) =>
              err._tag === "QueryError"
                ? failure("invalid", err.message)
                : failure("unavailable", err.message),
            ),
          ),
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
              ),
          ).pipe(Effect.as({ ok: true })),
        pauseAll: () =>
          attempt(() =>
            db
              .update(automations)
              .set({ enabled: false })
              .where(eq(automations.tenantId, tenantId)),
          ).pipe(Effect.asVoid),
        history: (id: string) =>
          attempt(() =>
            db
              .select()
              .from(automationRuns)
              .where(
                and(
                  eq(automationRuns.tenantId, tenantId),
                  eq(automationRuns.automationId, id),
                ),
              )
              .limit(100),
          ),
        historyPage: (
          id: string,
          input: ListQueryInput<typeof AutomationRunListQuery> = {},
        ) =>
          runListQuery(db, automationRuns, AutomationRunTableQuery, input, {
            scopeKey: `tenant:${tenantId}:automation:${id}`,
            where: [
              eq(automationRuns.tenantId, tenantId),
              eq(automationRuns.automationId, id),
            ],
            dialect: authDatabaseProvider,
          }).pipe(
            Effect.mapError((err) =>
              err._tag === "QueryError"
                ? failure("invalid", err.message)
                : failure("unavailable", err.message),
            ),
          ),
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}
