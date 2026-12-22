import { BudgetRequestSchema, JobBudgetSchema, MeteredActionPublicSchema } from "@domains/credits/api";
import { NativeJobListQuery, NativeJobSchema, RequestNativeJob } from "@domains/native-jobs/api";
import { EventDeliveryListQuery, EventDeliveryPublicSchema } from "@domains/outbox/api";
import { Schema } from "effect";
import {
  ApiOkSchema,
  BILLABLE,
  bodyContract,
  contract,
  listContract,
  READ,
  resourceParams,
  signedInGroup,
  tenantParams,
  WRITE,
  WRITE_IDEMPOTENT,
} from "../../platform/contract";

export const NativeBudgetResponseSchema = Schema.Struct({
  budget: JobBudgetSchema,
  actions: Schema.Array(MeteredActionPublicSchema),
  requests: Schema.Array(BudgetRequestSchema),
});

export const nativeBudget = contract("GET", {
  id: "nativeBudget",
  group: "native",
  command: "native budget",
  path: "/api/organizations/:tenantId/native-jobs/:id/budget",
  access: "member",
  effects: READ,
  params: resourceParams,
  output: NativeBudgetResponseSchema,
});

export const approveNativeBudget = bodyContract("POST", {
  id: "approveNativeBudget",
  group: "native",
  command: "native approve",
  path: "/api/organizations/:tenantId/native-jobs/:id/budget/approve",
  access: "admin",
  effects: WRITE_IDEMPOTENT,
  params: resourceParams,
  body: Schema.Struct({
    requestId: Schema.String,
    expectedRevision: Schema.Int,
    newBudgetCredits: Schema.Int,
  }),
  output: JobBudgetSchema,
});

export const rejectNativeBudget = bodyContract("POST", {
  id: "rejectNativeBudget",
  group: "native",
  command: "native reject",
  path: "/api/organizations/:tenantId/native-jobs/:id/budget/reject",
  access: "admin",
  effects: WRITE,
  params: resourceParams,
  body: Schema.Struct({
    requestId: Schema.String,
    expectedRevision: Schema.Int,
  }),
  output: BudgetRequestSchema,
});

export const reconcileNativeUsage = bodyContract("POST", {
  id: "reconcileNativeUsage",
  group: "native",
  command: "native reconcile",
  path: "/api/organizations/:tenantId/native-jobs/:id/budget/reconcile",
  access: "admin",
  effects: WRITE,
  params: resourceParams,
  body: Schema.Struct({
    actionId: Schema.String,
    actualCredits: Schema.Int,
    evidence: Schema.String,
  }),
  output: JobBudgetSchema,
});

export const nativeDeliveries = listContract({
  id: "nativeDeliveries",
  group: "native",
  command: "native deliveries",
  path: "/api/organizations/:tenantId/native-deliveries",
  access: "admin",
  effects: READ,
  params: tenantParams,
  query: EventDeliveryListQuery,
  item: EventDeliveryPublicSchema,
});

export const replayNativeDelivery = contract("POST", {
  id: "replayNativeDelivery",
  group: "native",
  command: "native replay",
  path: "/api/organizations/:tenantId/native-deliveries/:id/replay",
  access: "admin",
  effects: WRITE,
  params: resourceParams,
  output: ApiOkSchema,
});

export const requestNativeJob = bodyContract("POST", {
  id: "requestNativeJob",
  group: "native",
  command: "native request",
  path: "/api/organizations/:tenantId/native-jobs",
  access: "admin",
  effects: BILLABLE,
  params: tenantParams,
  body: RequestNativeJob,
  output: NativeJobSchema,
});

export const getNativeJob = contract("GET", {
  id: "getNativeJob",
  group: "native",
  command: "native status",
  path: "/api/organizations/:tenantId/native-jobs/:id",
  access: "member",
  effects: READ,
  params: resourceParams,
  output: NativeJobSchema,
});

export const listNativeJobs = listContract({
  id: "listNativeJobs",
  group: "native",
  command: "native list",
  path: "/api/organizations/:tenantId/native-jobs",
  access: "member",
  effects: READ,
  params: tenantParams,
  query: NativeJobListQuery,
  item: NativeJobSchema,
});

export const cancelNativeJob = contract("POST", {
  id: "cancelNativeJob",
  group: "native",
  command: "native cancel",
  path: "/api/organizations/:tenantId/native-jobs/:id/cancel",
  access: "admin",
  effects: WRITE,
  params: resourceParams,
  output: NativeJobSchema,
});

export const nativeContracts = [
  nativeBudget,
  approveNativeBudget,
  rejectNativeBudget,
  reconcileNativeUsage,
  nativeDeliveries,
  replayNativeDelivery,
  requestNativeJob,
  getNativeJob,
  listNativeJobs,
  cancelNativeJob,
] as const;
export const nativeGroup = signedInGroup("native", nativeContracts);
