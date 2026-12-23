import { AppApi } from "@tx-agent-kit/application/api";
import { Layer, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { AppClient } from "@/lib/app-client";
import { NativeJobsTag } from "@/lib/query-tags";

export class NativeJobsQuery extends UiHttpApi.QueryService<NativeJobsQuery>()(
  "nativeJobs/List",
  {
    api: AppApi,
    client: AppClient,
    group: "native",
    endpoint: "listNativeJobs",
    staleTime: "15 seconds",
    tags: [NativeJobsTag],
  },
) {}

export class NativeJobDetailQuery extends UiHttpApi.QueryService<NativeJobDetailQuery>()(
  "nativeJobs/Get",
  {
    api: AppApi,
    client: AppClient,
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
    api: AppApi,
    client: AppClient,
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
    api: AppApi,
    client: AppClient,
    group: "native",
    endpoint: "nativeDeliveries",
    staleTime: "15 seconds",
    tags: [NativeJobsTag],
  },
) {}

export class ApproveNativeBudgetCommand extends UiHttpApi.CommandService<ApproveNativeBudgetCommand>()(
  "nativeJobs/ApproveBudget",
  {
    api: AppApi,
    client: AppClient,
    group: "native",
    endpoint: "approveNativeBudget",
    invalidates: () => [NativeJobsTag],
  },
) {}

export class RejectNativeBudgetCommand extends UiHttpApi.CommandService<RejectNativeBudgetCommand>()(
  "nativeJobs/RejectBudget",
  {
    api: AppApi,
    client: AppClient,
    group: "native",
    endpoint: "rejectNativeBudget",
    invalidates: () => [NativeJobsTag],
  },
) {}

export class ReconcileNativeUsageCommand extends UiHttpApi.CommandService<ReconcileNativeUsageCommand>()(
  "nativeJobs/ReconcileUsage",
  {
    api: AppApi,
    client: AppClient,
    group: "native",
    endpoint: "reconcileNativeUsage",
    invalidates: () => [NativeJobsTag],
  },
) {}

export class CancelNativeJobCommand extends UiHttpApi.CommandService<CancelNativeJobCommand>()(
  "nativeJobs/Cancel",
  {
    api: AppApi,
    client: AppClient,
    group: "native",
    endpoint: "cancelNativeJob",
    invalidates: () => [NativeJobsTag],
  },
) {}

export class ReplayNativeDeliveryCommand extends UiHttpApi.CommandService<ReplayNativeDeliveryCommand>()(
  "nativeJobs/ReplayDelivery",
  {
    api: AppApi,
    client: AppClient,
    group: "native",
    endpoint: "replayNativeDelivery",
    invalidates: () => [NativeJobsTag],
  },
) {}

export const NativeJobsLayer = Layer.mergeAll(
  NativeJobsQuery.layer,
  NativeJobDetailQuery.layer,
  NativeBudgetQuery.layer,
  NativeDeliveriesQuery.layer,
  ApproveNativeBudgetCommand.layer,
  RejectNativeBudgetCommand.layer,
  ReconcileNativeUsageCommand.layer,
  CancelNativeJobCommand.layer,
  ReplayNativeDeliveryCommand.layer,
);
