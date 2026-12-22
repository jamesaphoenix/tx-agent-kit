import { tenantTables as automation } from "@domains/automation/schema";
import { tenantTables as creditsPublic } from "@domains/credits/schema";
import { internalTenantTables as creditsInternal } from "@domains/credits/schema.internal";
import { tenantTables as feature_board } from "@domains/feature-board/schema";
import { tenantTables as outboxPublic } from "@domains/outbox/schema";
import { internalTenantTables as outboxInternal } from "@domains/outbox/schema.internal";
import { tenantTables as audit } from "@domains/audit/schema";
import { tenantTables as emailPublic } from "@domains/email/schema";
import { internalTenantTables as emailInternal } from "@domains/email/schema.internal";
import { tenantTables as nativeJobs } from "@domains/native-jobs/schema";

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
