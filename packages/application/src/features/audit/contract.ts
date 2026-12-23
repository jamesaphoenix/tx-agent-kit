import { AuditLogListQuery, AuditLogSchema } from "@domains/audit/api";
import { listContract, READ, tenantParams } from "../../platform/contract";

export const listAuditLog = listContract({
  id: "listAuditLog",
  group: "organizations",
  command: "audit list",
  path: "/api/organizations/:tenantId/audit",
  access: "admin",
  effects: READ,
  params: tenantParams,
  query: AuditLogListQuery,
  item: AuditLogSchema,
});
