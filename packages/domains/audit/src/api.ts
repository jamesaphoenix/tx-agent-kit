import { createSelectSchema } from "drizzle-orm/effect-schema";
import { defineListQuery, Filter, publicRecord } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";
import { auditLog, notifications } from "./schema";

export const AuditLogSchema = publicRecord(createSelectSchema(auditLog), {
  public: ["id", "tenantId", "actorId", "action", "resourceId", "createdAt"],
  private: [],
});

export const NotificationSchema = publicRecord(
  createSelectSchema(notifications),
  {
    public: ["id", "tenantId", "userId", "title", "readAt", "createdAt"],
    private: [],
  },
);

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

export const NotificationListQuery = defineListQuery({
  name: "audit.notifications",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "id"],
  filters: {
    title: Filter.text(),
    readAt: Filter.nullable(),
    createdAt: Filter.number(),
  },
});

export const AuditErrors = AppHttpErrors;
