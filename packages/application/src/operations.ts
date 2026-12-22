import { adminOperations } from "./features/admin/operations";
import { keysOperations } from "./features/api-keys/operations";
import { auditOperations } from "./features/audit/operations";
import { authOperations } from "./features/auth/operations";
import { automationsOperations } from "./features/automation/operations";
import { billingOperations } from "./features/billing/operations";
import { campaignsOperations } from "./features/campaigns/operations";
import { creditsOperations } from "./features/credits/operations";
import { emailOperations, emailPublicOperations } from "./features/email/operations";
import { featuresOperations } from "./features/feature-board/operations";
import { feedbackOperations, feedbackPublicOperations } from "./features/feedback/operations";
import { healthOperations } from "./features/health/operations";
import { modulesPublicOperations } from "./features/modules/operations";
import { nativeOperations } from "./features/native-jobs/operations";
import { notificationsOperations } from "./features/notifications/operations";
import {
  invitesOperations,
  membersOperations,
  organizationsOperations,
  permissionsOperations,
  workspaceOperations,
} from "./features/organization/operations";
import { jobsOperations } from "./features/outbox/operations";
// scaffold:imports

/** Checks at compile time that every operation sits under its own id. */
const keyedById = <Ops extends { readonly [Id in keyof Ops]: { readonly id: Id } }>(ops: Ops) => ops;

export const operationsById = keyedById({
  ...nativeOperations,
  ...authOperations,
  ...healthOperations,
  ...organizationsOperations,
  ...auditOperations,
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
  // scaffold:operations
});

export type OperationById = typeof operationsById;
export type OperationId = keyof OperationById;
export type Operation = OperationById[OperationId];

export const operations: readonly Operation[] = Object.values(operationsById);

export type OperationResult<Id extends string> = Id extends OperationId
  ? OperationById[Id]["output"]["Type"]
  : Operation["output"]["Type"];
