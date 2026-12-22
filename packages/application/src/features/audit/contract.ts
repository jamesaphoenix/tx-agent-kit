import { AuditLogSchema } from "@tx-agent-kit/audit/api";
import { Schema } from "effect";
import { listContract, READ, tenantParams } from "../../platform/contract";

export const listAuditLog = listContract({
  id: "listAuditLog",
  group: "organizations",
  command: "audit list",
  path: "/api/organizations/:tenantId/audit",
  access: "admin",
  effects: READ,
  params: tenantParams,
  output: Schema.Array(AuditLogSchema),
});
