import { tenantTables as automation } from "@tx-agent-kit/automation/schema";
import { tenantTables as creditsPublic } from "@tx-agent-kit/credits/schema";
import { internalTenantTables as creditsInternal } from "@tx-agent-kit/credits/schema.internal";
import { tenantTables as feature_board } from "@tx-agent-kit/feature-board/schema";
import { tenantTables as outboxPublic } from "@tx-agent-kit/outbox/schema";
import { internalTenantTables as outboxInternal } from "@tx-agent-kit/outbox/schema.internal";
import { tenantTables as audit } from "@tx-agent-kit/audit/schema";
import { tenantTables as emailPublic } from "@tx-agent-kit/email/schema";
import { internalTenantTables as emailInternal } from "@tx-agent-kit/email/schema.internal";
import { tenantTables as nativeJobs } from "@tx-agent-kit/native-jobs/schema";

const credits = { ...creditsPublic, ...creditsInternal };
const outbox = { ...outboxPublic, ...outboxInternal };
const email = { ...emailPublic, ...emailInternal };

export const tenantSchema = {
  ...automation,
  ...credits,
  ...feature_board,
  ...outbox,
  ...audit,
  ...email,
  ...nativeJobs,
};

export const tenantOwnership = {
  automation,
  credits,
  "feature-board": feature_board,
  outbox,
  audit,
  email,
  "native-jobs": nativeJobs,
};
