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
import { nativeJobsOperations } from "./operations/native-jobs";
// scaffold:imports

/** Checks at compile time that every operation sits under its own id. */
const keyedById = <Ops extends { readonly [Id in keyof Ops]: { readonly id: Id } }>(ops: Ops) => ops;

export const operationsById = keyedById({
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
});

export type OperationById = typeof operationsById;
export type OperationId = keyof OperationById;
export type Operation = OperationById[OperationId];

export const operations: readonly Operation[] = Object.values(operationsById);

export type OperationResult<Id extends string> = Id extends OperationId
  ? OperationById[Id]["output"]["Type"]
  : Operation["output"]["Type"];
