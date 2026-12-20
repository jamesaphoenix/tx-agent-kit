import { controlTables as feedbackPublic } from "@tx-agent-kit/feedback/schema";
import { internalControlTables as feedbackInternal } from "@tx-agent-kit/feedback/schema.internal";
import { controlTables as authPublic } from "@tx-agent-kit/auth/schema";
import { internalControlTables as authInternal } from "@tx-agent-kit/auth/schema.internal";
import { controlTables as organization } from "@tx-agent-kit/organization/schema";
import { controlTables as tenancyPublic } from "@tx-agent-kit/tenancy/schema";
import { internalControlTables as tenancyInternal } from "@tx-agent-kit/tenancy/schema.internal";
import { controlTables as billingPublic } from "@tx-agent-kit/billing/schema";
import { internalControlTables as billingInternal } from "@tx-agent-kit/billing/schema.internal";

const feedback = { ...feedbackPublic, ...feedbackInternal };
const auth = { ...authPublic, ...authInternal };
const tenancy = { ...tenancyPublic, ...tenancyInternal };
const billing = { ...billingPublic, ...billingInternal };

export const controlSchema = {
  ...feedback,
  ...auth,
  ...organization,
  ...tenancy,
  ...billing,
};

export const controlOwnership = {
  feedback,
  auth,
  organization,
  tenancy,
  billing,
};
