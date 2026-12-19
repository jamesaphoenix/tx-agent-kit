import { adminOperations } from "./operations/admin";
import { authOperations } from "./operations/auth";
import { automationsOperations } from "./operations/automations";
import { billingOperations } from "./operations/billing";
import { campaignsOperations } from "./operations/campaigns";
import { creditsOperations } from "./operations/credits";
import { emailOperations } from "./operations/email";
import { emailPublicOperations } from "./operations/email-public";
import { featuresOperations } from "./operations/features";
import { feedbackOperations } from "./operations/feedback";
import { feedbackPublicOperations } from "./operations/feedback-public";
import { healthOperations } from "./operations/health";
import { invitesOperations } from "./operations/invites";
import { jobsOperations } from "./operations/jobs";
import { keysOperations } from "./operations/keys";
import { membersOperations } from "./operations/members";
import { modulesPublicOperations } from "./operations/modules-public";
import { notificationsOperations } from "./operations/notifications";
import { organizationsOperations } from "./operations/organizations";
import { permissionsOperations } from "./operations/permissions";
import { workspaceOperations } from "./operations/workspace";
export type Operation = (typeof operations)[number];

import { nativeJobsOperations } from "./operations/native-jobs";
// scaffold:imports

export const operations = [
  ...nativeJobsOperations,
  // scaffold:operations
  ...authOperations,
  ...healthOperations,
  ...organizationsOperations,
  ...workspaceOperations,
  ...membersOperations,
  ...invitesOperations,
  ...permissionsOperations,
  ...creditsOperations,
  ...featuresOperations,
  ...notificationsOperations,
  ...billingOperations,
  ...jobsOperations,
  ...feedbackPublicOperations,
  ...feedbackOperations,
  ...emailOperations,
  ...emailPublicOperations,
  ...keysOperations,
  ...modulesPublicOperations,
  ...adminOperations,
  ...campaignsOperations,
  ...automationsOperations,
];

export type OperationById = { [D in Operation as D["id"]]: D };
export type OperationId = keyof OperationById;

export const operationsById = Object.fromEntries(
  operations.map((operation) => [operation.id, operation]),
) as OperationById;

type Definition = (typeof operations)[number];
type OperationOutputs = { [D in Definition as D["id"]]: D["output"]["Type"] };
export type OperationResult<Id extends string> =
  Id extends keyof OperationOutputs
    ? OperationOutputs[Id]
    : OperationOutputs[keyof OperationOutputs];
