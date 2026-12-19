// Test-only row builders backed by @tx-agent-kit/testing.
import { makeTableFactory } from "@tx-agent-kit/testing";
import { auditLog, notifications } from "./schema";

export const auditLogFactory = makeTableFactory(auditLog, {
  required: ["tenantId", "actorId", "resourceId"],
});

export const notificationsFactory = makeTableFactory(notifications, {
  required: ["tenantId", "userId"],
});

export const createAuditLogFactory = auditLogFactory.buildInsert;
export const createNotificationsFactory = notificationsFactory.buildInsert;

export const testFactories = {
  audit_log: createAuditLogFactory,
  notifications: createNotificationsFactory,
};
