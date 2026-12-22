import {
  Database,
  attempt,
  authDatabaseProvider,
  failure,
} from "@tx-agent-kit/runtime";
import type { ListQueryInput } from "@tx-agent-kit/query";
import { runListQuery } from "@tx-agent-kit/query/drizzle";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { AuditLogListQuery, NotificationListQuery } from "./api";
import { auditLog, notifications } from "./schema";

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

export class Audit extends Context.Service<Audit>()("@domains/audit/service/Audit", {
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
        runListQuery(db, auditLog, AuditLogListQuery, input, {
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
        runListQuery(db, notifications, NotificationListQuery, input, {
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
