import {
  Database,
  attempt,
  authDatabaseProvider,
  failure,
} from "@tx-agent-kit/runtime";
import { Filter, type ListQueryInput } from "@tx-agent-kit/query";
import {
  defineTableListQuery,
  runListQuery,
} from "@tx-agent-kit/query/drizzle";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import {
  AuditLogListQuery,
  NotificationListQuery,
  type AuditLog,
  type NotificationItem,
} from "./api";
import { auditLog, notifications } from "./schema";

type CheckDtoParity<Dto, Row extends Dto> = [
  keyof Row extends keyof Dto ? true : never,
  keyof Dto extends keyof Row ? true : never,
];
const _auditDtoParity: [
  CheckDtoParity<AuditLog, typeof auditLog.$inferSelect>,
  CheckDtoParity<NotificationItem, typeof notifications.$inferSelect>,
] = [
  [true, true],
  [true, true],
];
void _auditDtoParity;

const AuditLogTableQuery = defineTableListQuery(auditLog, {
  name: AuditLogListQuery.name,
  id: auditLog.id,
  defaultSort: AuditLogListQuery.defaultSort,
  sortable: {
    createdAt: auditLog.createdAt,
    action: auditLog.action,
    id: auditLog.id,
  },
  filters: {
    actorId: { column: auditLog.actorId, filter: Filter.text() },
    action: { column: auditLog.action, filter: Filter.text() },
    resourceId: { column: auditLog.resourceId, filter: Filter.text() },
    createdAt: { column: auditLog.createdAt, filter: Filter.number() },
  },
});

const NotificationTableQuery = defineTableListQuery(notifications, {
  name: NotificationListQuery.name,
  id: notifications.id,
  defaultSort: NotificationListQuery.defaultSort,
  sortable: {
    createdAt: notifications.createdAt,
    id: notifications.id,
  },
  filters: {
    title: { column: notifications.title, filter: Filter.text() },
    createdAt: { column: notifications.createdAt, filter: Filter.number() },
  },
});

export const auditRow = (
  tenantId: string,
  actorId: string,
  action: string,
  resourceId: string,
) => ({
  id: crypto.randomUUID(),
  tenantId,
  actorId,
  action,
  resourceId,
  createdAt: Date.now(),
});

export class Audit extends Context.Service<Audit>()("@tx-agent-kit/audit/service/Audit", {
  make: Effect.gen(function* () {
    const { tenantId, tenantClient: db } = yield* Database;
    return {
      read: (userId: string, id: string, read: boolean) =>
        attempt(() =>
          db
            .update(notifications)
            .set({ readAt: read ? Date.now() : null })
            .where(
              and(
                eq(notifications.tenantId, tenantId),
                eq(notifications.id, id),
                eq(notifications.userId, userId),
              ),
            ),
        ).pipe(Effect.as({ ok: true })),
      auditLogPage: (
        input: ListQueryInput<typeof AuditLogListQuery> = {},
      ) =>
        runListQuery(db, auditLog, AuditLogTableQuery, input, {
          scopeKey: `tenant:${tenantId}`,
          where: [eq(auditLog.tenantId, tenantId)],
          dialect: authDatabaseProvider,
        }).pipe(
          Effect.mapError((err) =>
            err._tag === "QueryError"
              ? failure("invalid", err.message)
              : failure("unavailable", err.message),
          ),
        ),
      notify: (eventId: string, userId: string, title: string) =>
        attempt(() =>
          db
            .insert(notifications)
            .values({
              id: `${eventId}:${userId}`,
              tenantId,
              userId,
              title,
              createdAt: Date.now(),
            })
            .onConflictDoNothing(),
        ),
      notifications: (userId: string) =>
        attempt(() =>
          db
            .select()
            .from(notifications)
            .where(
              and(
                eq(notifications.tenantId, tenantId),
                eq(notifications.userId, userId),
              ),
            )
            .limit(100),
        ),
      notificationsPage: (
        userId: string,
        input: ListQueryInput<typeof NotificationListQuery> = {},
      ) =>
        runListQuery(db, notifications, NotificationTableQuery, input, {
          scopeKey: `tenant:${tenantId}:user:${userId}`,
          where: [
            eq(notifications.tenantId, tenantId),
            eq(notifications.userId, userId),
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
}) {
  static readonly Live = Layer.effect(this, this.make);
}
