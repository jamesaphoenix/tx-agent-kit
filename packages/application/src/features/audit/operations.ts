import { Audit, AuditLogListQuery } from "@tx-agent-kit/audit";
import { inTenant } from "../../platform/context";
import { implement } from "../../platform/operation";
import { listItems } from "../../platform/list";
import * as contract from "./contract";

export const auditOperations = {
  listAuditLog: implement(contract.listAuditLog, (c, i) =>
    inTenant(
      c.env,
      i.tenantId,
      Audit.use((s) => listItems(i, AuditLogListQuery, s.auditLogPage)),
      Audit.Live,
    ),
  ),
};
