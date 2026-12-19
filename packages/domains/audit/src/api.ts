import { Schema } from "effect";
import { defineListQuery, Filter } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";

export const AuditLogSchema = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  actorId: Schema.String,
  action: Schema.String,
  resourceId: Schema.String,
  createdAt: Schema.Int,
});
export type AuditLog = typeof AuditLogSchema.Type;

export const NotificationSchema = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  userId: Schema.String,
  title: Schema.String,
  readAt: Schema.NullOr(Schema.Int),
  createdAt: Schema.Int,
});
export type NotificationItem = typeof NotificationSchema.Type;

/** Transitional alias for Wave 1 compatibility; prefer NotificationSchema. */
export const Notification = NotificationSchema;

export const AuditLogListQuery = defineListQuery({
  name: "audit.logs",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "action", "id"],
  filters: {
    actorId: Filter.text(),
    action: Filter.text(),
    resourceId: Filter.text(),
    createdAt: Filter.number(),
  },
});

export const AuditLogPageSchema = AuditLogListQuery.PageSchema(AuditLogSchema);

export const NotificationListQuery = defineListQuery({
  name: "audit.notifications",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "id"],
  filters: {
    title: Filter.text(),
    createdAt: Filter.number(),
  },
});

export const NotificationPageSchema =
  NotificationListQuery.PageSchema(NotificationSchema);

export const AuditErrors = AppHttpErrors;
