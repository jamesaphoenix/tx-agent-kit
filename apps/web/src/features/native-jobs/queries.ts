import { EdgeApi } from "@tx-agent-kit/application/api";
import { Layer, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import { NativeJobsTag } from "@/lib/query-tags";

export class NativeJobsQuery extends UiHttpApi.QueryService<NativeJobsQuery>()(
  "nativeJobs/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "native",
    endpoint: "listNativeJobs",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId }, query: {} }),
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
    request: ({ tenantId }) => ({ params: { tenantId }, query: {} }),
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
