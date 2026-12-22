import { Audit } from "@domains/audit";
import { inTenant } from "../../platform/context";
import { implement } from "../../platform/operation";
import * as contract from "./contract";

export const auditOperations = {
  listAuditLog: implement(contract.listAuditLog, (c, i) =>
    inTenant(
      c.env,
      i.tenantId,
      Audit.use((s) => s.auditLogPage(i)),
      Audit.Live,
    ),
  ),
};
