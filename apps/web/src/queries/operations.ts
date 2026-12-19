import { EdgeApi } from "@tx-agent-kit/application/api";
import { Layer, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import {
  AuditTag,
  AutomationsTag,
  CampaignsTag,
  EmailTag,
  NativeJobsTag,
  NotificationsTag,
} from "./tags";

export class NotificationsQuery extends UiHttpApi.QueryService<NotificationsQuery>()(
  "notifications/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "organizations",
    endpoint: "listNotifications",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "15 seconds",
    tags: [NotificationsTag],
  },
) {}

export class ReadNotificationCommand extends UiHttpApi.CommandService<ReadNotificationCommand>()(
  "notifications/Read",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "notifications",
    endpoint: "readNotification",
    invalidates: () => [NotificationsTag],
  },
) {}

export class EmailQuery extends UiHttpApi.QueryService<EmailQuery>()(
  "email/DeliveryStatus",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "email",
    endpoint: "getEmailDeliveryStatus",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "1 minute",
    tags: [EmailTag],
  },
) {}

export class EmailPreviewsQuery extends UiHttpApi.QueryService<EmailPreviewsQuery>()(
  "email/Previews",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "email",
    endpoint: "emailPreviews",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "15 seconds",
    tags: [EmailTag],
  },
) {}

export class EmailPreferencesQuery extends UiHttpApi.QueryService<EmailPreferencesQuery>()(
  "email/Preferences",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "email",
    endpoint: "emailPreferences",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "30 seconds",
    tags: [EmailTag],
  },
) {}

export class SetEmailPreferencesCommand extends UiHttpApi.CommandService<SetEmailPreferencesCommand>()(
  "email/SetPreferences",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "email",
    endpoint: "setEmailPreferences",
    invalidates: () => [EmailTag],
  },
) {}

export class UnsubscribeCommand extends UiHttpApi.CommandService<UnsubscribeCommand>()(
  "email/Unsubscribe",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "emailPublic",
    endpoint: "unsubscribe",
  },
) {}

export class CampaignsQuery extends UiHttpApi.QueryService<CampaignsQuery>()(
  "campaigns/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "campaigns",
    endpoint: "listCampaigns",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "30 seconds",
    tags: [CampaignsTag],
  },
) {}

export class CreateCampaignCommand extends UiHttpApi.CommandService<CreateCampaignCommand>()(
  "campaigns/Create",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "campaigns",
    endpoint: "createCampaign",
    invalidates: () => [CampaignsTag],
  },
) {}

export class EnrollCampaignCommand extends UiHttpApi.CommandService<EnrollCampaignCommand>()(
  "campaigns/Enroll",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "campaigns",
    endpoint: "enrollCampaign",
    invalidates: () => [CampaignsTag],
  },
) {}

export class CancelCampaignCommand extends UiHttpApi.CommandService<CancelCampaignCommand>()(
  "campaigns/Cancel",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "campaigns",
    endpoint: "cancelCampaign",
    invalidates: () => [CampaignsTag],
  },
) {}

export class AutomationsQuery extends UiHttpApi.QueryService<AutomationsQuery>()(
  "automations/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "automations",
    endpoint: "listAutomations",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "30 seconds",
    tags: [AutomationsTag],
  },
) {}

export class AutomationHistoryQuery extends UiHttpApi.QueryService<AutomationHistoryQuery>()(
  "automations/History",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "automations",
    endpoint: "automationHistory",
    args: { tenantId: Schema.String, id: Schema.String },
    request: ({ tenantId, id }) => ({ params: { tenantId, id } }),
    staleTime: "15 seconds",
    tags: [AutomationsTag],
  },
) {}

export class CreateAutomationCommand extends UiHttpApi.CommandService<CreateAutomationCommand>()(
  "automations/Create",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "automations",
    endpoint: "createAutomation",
    invalidates: () => [AutomationsTag],
  },
) {}

export class PauseAutomationCommand extends UiHttpApi.CommandService<PauseAutomationCommand>()(
  "automations/Pause",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "automations",
    endpoint: "pauseAutomation",
    invalidates: () => [AutomationsTag],
  },
) {}

export class NativeJobsQuery extends UiHttpApi.QueryService<NativeJobsQuery>()(
  "nativeJobs/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "native",
    endpoint: "listNativeJobs",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "15 seconds",
    tags: [NativeJobsTag],
  },
) {}

export class NativeJobDetailQuery extends UiHttpApi.QueryService<NativeJobDetailQuery>()(
  "nativeJobs/Get",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "native",
    endpoint: "getNativeJob",
    args: { tenantId: Schema.String, id: Schema.String },
    request: ({ tenantId, id }) => ({ params: { tenantId, id } }),
    staleTime: "15 seconds",
    tags: [NativeJobsTag],
  },
) {}

export class NativeBudgetQuery extends UiHttpApi.QueryService<NativeBudgetQuery>()(
  "nativeJobs/Budget",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "native",
    endpoint: "nativeBudget",
    args: { tenantId: Schema.String, id: Schema.String },
    request: ({ tenantId, id }) => ({ params: { tenantId, id } }),
    staleTime: "15 seconds",
    tags: [NativeJobsTag],
  },
) {}

export class NativeDeliveriesQuery extends UiHttpApi.QueryService<NativeDeliveriesQuery>()(
  "nativeJobs/Deliveries",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "native",
    endpoint: "nativeDeliveries",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "15 seconds",
    tags: [NativeJobsTag],
  },
) {}

export class ApproveNativeBudgetCommand extends UiHttpApi.CommandService<ApproveNativeBudgetCommand>()(
  "nativeJobs/ApproveBudget",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "native",
    endpoint: "approveNativeBudget",
    invalidates: () => [NativeJobsTag],
  },
) {}

export class RejectNativeBudgetCommand extends UiHttpApi.CommandService<RejectNativeBudgetCommand>()(
  "nativeJobs/RejectBudget",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "native",
    endpoint: "rejectNativeBudget",
    invalidates: () => [NativeJobsTag],
  },
) {}

export class ReconcileNativeUsageCommand extends UiHttpApi.CommandService<ReconcileNativeUsageCommand>()(
  "nativeJobs/ReconcileUsage",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "native",
    endpoint: "reconcileNativeUsage",
    invalidates: () => [NativeJobsTag],
  },
) {}

export class CancelNativeJobCommand extends UiHttpApi.CommandService<CancelNativeJobCommand>()(
  "nativeJobs/Cancel",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "native",
    endpoint: "cancelNativeJob",
    invalidates: () => [NativeJobsTag],
  },
) {}

export class ReplayNativeDeliveryCommand extends UiHttpApi.CommandService<ReplayNativeDeliveryCommand>()(
  "nativeJobs/ReplayDelivery",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "native",
    endpoint: "replayNativeDelivery",
    invalidates: () => [NativeJobsTag],
  },
) {}

export class AuditQuery extends UiHttpApi.QueryService<AuditQuery>()(
  "audit/Jobs",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "jobs",
    endpoint: "listJobs",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId } }),
    staleTime: "15 seconds",
    tags: [AuditTag],
  },
) {}

export class DrainJobsCommand extends UiHttpApi.CommandService<DrainJobsCommand>()(
  "audit/DrainJobs",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "jobs",
    endpoint: "drainJobs",
    invalidates: () => [AuditTag],
  },
) {}

export const OperationsLayer = Layer.mergeAll(
  NotificationsQuery.layer,
  ReadNotificationCommand.layer,
  EmailQuery.layer,
  EmailPreviewsQuery.layer,
  EmailPreferencesQuery.layer,
  SetEmailPreferencesCommand.layer,
  UnsubscribeCommand.layer,
  CampaignsQuery.layer,
  CreateCampaignCommand.layer,
  EnrollCampaignCommand.layer,
  CancelCampaignCommand.layer,
  AutomationsQuery.layer,
  AutomationHistoryQuery.layer,
  CreateAutomationCommand.layer,
  PauseAutomationCommand.layer,
  NativeJobsQuery.layer,
  NativeJobDetailQuery.layer,
  NativeBudgetQuery.layer,
  NativeDeliveriesQuery.layer,
  ApproveNativeBudgetCommand.layer,
  RejectNativeBudgetCommand.layer,
  ReconcileNativeUsageCommand.layer,
  CancelNativeJobCommand.layer,
  ReplayNativeDeliveryCommand.layer,
  AuditQuery.layer,
  DrainJobsCommand.layer,
);
