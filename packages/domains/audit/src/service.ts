import { Database, attempt, required, runListQuery } from "@tx-agent-kit/runtime";
import type { ListQueryInput } from "@tx-agent-kit/query";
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
            )
            .returning({ id: notifications.id }),
        ).pipe(
          Effect.flatMap((rows) => required(rows[0], "Notification not found.")),
          Effect.as({ ok: true }),
        ),
      auditLogPage: (
        input: ListQueryInput<typeof AuditLogListQuery> = {},
      ) =>
        runListQuery(db, AuditLogListQuery, input, {
          table: auditLog,
          where: eq(auditLog.tenantId, tenantId),
        }),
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
      notificationsPage: (
        userId: string,
        input: ListQueryInput<typeof NotificationListQuery> = {},
      ) =>
        runListQuery(db, NotificationListQuery, input, {
          table: notifications,
          where: and(
            eq(notifications.tenantId, tenantId),
            eq(notifications.userId, userId),
          ),
        }),
    };
  }),
}) {
  static readonly Live = Layer.effect(this, this.make);
}
