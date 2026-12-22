import { controlTables as feedbackPublic } from "@domains/feedback/schema";
import { internalControlTables as feedbackInternal } from "@domains/feedback/schema.internal";
import { controlTables as authPublic } from "@domains/auth/schema";
import { internalControlTables as authInternal } from "@domains/auth/schema.internal";
import { controlTables as organization } from "@domains/organization/schema";
import { controlTables as tenancyPublic } from "@domains/tenancy/schema";
import { internalControlTables as tenancyInternal } from "@domains/tenancy/schema.internal";
import { controlTables as billingPublic } from "@domains/billing/schema";
import { internalControlTables as billingInternal } from "@domains/billing/schema.internal";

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
