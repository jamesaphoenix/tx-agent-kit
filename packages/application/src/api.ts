export { RequestTargetError, requestTarget, type RequestFields } from "./platform/request";
import { AuditLogSchema, NotificationSchema } from "@tx-agent-kit/audit/api";
import { ApiKeyPublicSchema } from "@tx-agent-kit/auth/api";
import {
  AutomationRunSchema,
  AutomationSchema,
  CreateAutomationInput,
} from "@tx-agent-kit/automation/api";
import {
  BillingCapabilities,
  BillingInvoiceSchema,
  BillingPreferenceAdminSchema,
  BillingPreferencePublicSchema,
  SubscriptionPublicSchema,
  UpdateRechargeInput,
} from "@tx-agent-kit/billing/api";
import {
  BudgetRequestSchema,
  CommitCredits,
  CreditAccountSchema,
  JobBudgetSchema,
  LedgerEntrySchema,
  MeteredActionPublicSchema,
  ReservationSchema,
  ReserveCredits,
  UsageRecordSchema,
} from "@tx-agent-kit/credits/api";
import {
  CampaignSchema,
  EmailDeliveryStatusSchema,
  EmailPreferencePublicSchema,
  EmailSendSchema,
} from "@tx-agent-kit/email/api";
import {
  CreateFeature,
  FeatureSchema,
  UpdateFeatureStatus,
} from "@tx-agent-kit/feature-board/api";
import {
  CreateFeedback,
  EmailFeedbackSessionQuerySchema,
  EmailFeedbackSessionResponseSchema,
  FeedbackCommentSchema,
  FeedbackHubSourceSchema,
  FeedbackRatingSchema,
  FeedbackReportSchema,
  FeedbackSchema,
  FeedbackSentimentSchema,
  FeedbackSinceWindowSchema,
  FeedbackTriageStatusSchema,
  FeedbackTriageUpdateRequestSchema,
  FeedbackTriageUpdateResponseSchema,
  PrivateFeedbackItemsResponseSchema,
  PrivateFeedbackRankingsResponseSchema,
  PrivateFeedbackSummaryResponseSchema,
  QueryBooleanSchema,
  QueryLimitSchema,
  SubmitEmailFeedbackInput,
  SubmitEmailFeedbackResponseSchema,
  SubmitFeedbackReportInput,
  UpsertFeedbackRatingInput,
} from "@tx-agent-kit/feedback/api";
import {
  NativeJobSchema,
  NativeJobTargetSchema,
  RequestNativeJob,
  type NativeJobRow,
} from "@tx-agent-kit/native-jobs/api";
import {
  InvitationSchema,
  MemberSchema,
  OrganizationSchema,
  OrganizationSummary,
  TeamSchema,
} from "@tx-agent-kit/organization/api";
import {
  DomainEventSchema,
  EventDeliveryPublicSchema,
} from "@tx-agent-kit/outbox/api";
// scaffold:api-imports
import {
  AppHttpErrors,
  AuthenticationError,
} from "@tx-agent-kit/runtime/errors";
import { Context, Effect, Layer, Schema } from "effect";
import { isJsonObject, isReadonlyArray } from "@tx-agent-kit/query";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import {
  HttpApi,
  HttpApiClient,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  OpenApi,
} from "effect/http-api";
import {
  exposed,
  type Access,
  type Effects,
  type Exposure,
  type Surface,
} from "./policy";

export {
  AppHttpErrors,
  BillingPreferenceAdminSchema,
  BillingPreferencePublicSchema,
  EmailFeedbackSessionResponseSchema,
  EmailPreferencePublicSchema,
  EventDeliveryPublicSchema,
  FeedbackHubSourceSchema,
  FeedbackRatingSchema,
  FeedbackReportSchema,
  FeedbackSentimentSchema,
  FeedbackSinceWindowSchema,
  FeedbackTriageStatusSchema,
  FeedbackTriageUpdateRequestSchema,
  FeedbackTriageUpdateResponseSchema,
  MeteredActionPublicSchema,
  NativeJobSchema,
  NativeJobTargetSchema,
  PrivateFeedbackItemsResponseSchema,
  PrivateFeedbackRankingsResponseSchema,
  PrivateFeedbackSummaryResponseSchema,
  QueryBooleanSchema,
  QueryLimitSchema,
  SubmitEmailFeedbackInput,
  SubmitEmailFeedbackResponseSchema,
  SubmitFeedbackReportInput,
  SubscriptionPublicSchema,
  UpsertFeedbackRatingInput,
  type NativeJobRow,
};

export const ApiId = Schema.String.pipe(
  Schema.check(Schema.isMinLength(1)),
  Schema.check(Schema.isMaxLength(200)),
);

export const ApiName = Schema.String.pipe(
  Schema.check(Schema.isMinLength(1)),
  Schema.check(Schema.isMaxLength(200)),
);

export const ApiOkSchema = Schema.Struct({ ok: Schema.Boolean });
export const ApiRoleSchema = Schema.Literals(["member", "admin"]);

export const MemberWithProfileSchema = MemberSchema.pipe(
  Schema.fieldsAssign(
    Schema.Struct({ name: Schema.String, email: Schema.String }).fields,
  ),
);

export const CapabilitySchema = Schema.Struct({
  id: Schema.String,
  command: Schema.String,
  method: Schema.String,
  path: Schema.String,
  access: Schema.String,
  status: Schema.Literals(["allowed", "requires_context"]),
  effects: Schema.Struct({
    readOnly: Schema.Boolean,
    billable: Schema.Boolean,
    destructive: Schema.Boolean,
    idempotent: Schema.Boolean,
  }),
  surfaces: Schema.Array(Schema.Literals(["api", "sdk", "cli", "mcp"])),
});
export type CapabilityRecord = typeof CapabilitySchema.Type;

export const IdentitySchema = Schema.Struct({
  userId: ApiId,
  keyTenantId: Schema.optional(Schema.String),
  permissions: Schema.optional(Schema.Array(Schema.String)),
});

export const NativeBudgetResponseSchema = Schema.Struct({
  budget: JobBudgetSchema,
  actions: Schema.Array(MeteredActionPublicSchema),
  requests: Schema.Array(BudgetRequestSchema),
});

export interface ApiPrincipal {
  readonly userId: string;
  readonly headers: Headers;
  readonly keyTenantId?: string;
  readonly permissions?: string[];
  readonly credential?: "key" | "oauth";
}

export class Principal extends Context.Service<Principal, ApiPrincipal>()(
  "@tx-agent-kit/application/api/Principal",
) {}

export class Authentication extends HttpApiMiddleware.Service<
  Authentication,
  { provides: Principal }
>()("Authentication", { error: AuthenticationError }) {}

const errors = AppHttpErrors;
const tenantParams = { tenantId: ApiId };
const resourceParams = { tenantId: ApiId, id: ApiId };
const idParams = { id: ApiId };

const nativeGroup = HttpApiGroup.make("native")
  .add(
    HttpApiEndpoint.get(
      "nativeBudget",
      "/api/organizations/:tenantId/native-jobs/:id/budget",
      {
        params: resourceParams,
        success: NativeBudgetResponseSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "approveNativeBudget",
      "/api/organizations/:tenantId/native-jobs/:id/budget/approve",
      {
        params: resourceParams,
        payload: Schema.Struct({
          requestId: Schema.String,
          expectedRevision: Schema.Int,
          newBudgetCredits: Schema.Int,
        }),
        success: JobBudgetSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "rejectNativeBudget",
      "/api/organizations/:tenantId/native-jobs/:id/budget/reject",
      {
        params: resourceParams,
        payload: Schema.Struct({
          requestId: Schema.String,
          expectedRevision: Schema.Int,
        }),
        success: BudgetRequestSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "reconcileNativeUsage",
      "/api/organizations/:tenantId/native-jobs/:id/budget/reconcile",
      {
        params: resourceParams,
        payload: Schema.Struct({
          actionId: Schema.String,
          actualCredits: Schema.Int,
          evidence: Schema.String,
        }),
        success: JobBudgetSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get(
      "nativeDeliveries",
      "/api/organizations/:tenantId/native-deliveries",
      {
        params: tenantParams,
        success: Schema.Array(EventDeliveryPublicSchema),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "replayNativeDelivery",
      "/api/organizations/:tenantId/native-deliveries/:id/replay",
      {
        params: resourceParams,
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "requestNativeJob",
      "/api/organizations/:tenantId/native-jobs",
      {
        params: tenantParams,
        payload: RequestNativeJob,
        success: NativeJobSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get(
      "getNativeJob",
      "/api/organizations/:tenantId/native-jobs/:id",
      {
        params: resourceParams,
        success: NativeJobSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get(
      "listNativeJobs",
      "/api/organizations/:tenantId/native-jobs",
      {
        params: tenantParams,
        success: Schema.Array(NativeJobSchema),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "cancelNativeJob",
      "/api/organizations/:tenantId/native-jobs/:id/cancel",
      {
        params: resourceParams,
        success: NativeJobSchema,
        error: errors,
      },
    ),
  )
  .middleware(Authentication);

const authGroup = HttpApiGroup.make("auth")
  .add(
    HttpApiEndpoint.get("getCapabilities", "/api/capabilities", {
      query: Schema.Struct({
        tenantId: Schema.optional(ApiId),
        workspaceId: Schema.optional(ApiId),
      }),
      success: Schema.Array(CapabilitySchema),
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.get("identity", "/api/identity", {
      success: IdentitySchema,
      error: errors,
    }),
  )
  .middleware(Authentication);

const healthGroup = HttpApiGroup.make("health").add(
  HttpApiEndpoint.get("health", "/api/health", {
    success: ApiOkSchema,
    error: errors,
  }),
);

const organizationsGroup = HttpApiGroup.make("organizations")
  .add(
    HttpApiEndpoint.get("listOrganizations", "/api/organizations", {
      success: Schema.Array(OrganizationSummary),
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.post("createOrganization", "/api/organizations", {
      payload: Schema.Struct({ name: ApiName, slug: ApiName }),
      success: Schema.Struct({ id: ApiId, name: ApiName }),
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.post(
      "bootstrapOrganization",
      "/api/organizations/:tenantId/bootstrap",
      {
        params: tenantParams,
        success: CreditAccountSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.patch(
      "updateOrganization",
      "/api/organizations/:tenantId",
      {
        params: tenantParams,
        payload: Schema.Struct({ name: ApiName }),
        success: Schema.Struct({ id: ApiId, name: ApiName }),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.delete(
      "deleteOrganization",
      "/api/organizations/:tenantId",
      {
        params: tenantParams,
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "transferOwnership",
      "/api/organizations/:tenantId/transfer",
      {
        params: tenantParams,
        payload: Schema.Struct({ id: ApiId }),
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get(
      "listNotifications",
      "/api/organizations/:tenantId/notifications",
      {
        params: tenantParams,
        success: Schema.Array(NotificationSchema),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get(
      "listAuditLog",
      "/api/organizations/:tenantId/audit",
      {
        params: tenantParams,
        success: Schema.Array(AuditLogSchema),
        error: errors,
      },
    ),
  )
  .middleware(Authentication);

const workspaceGroup = HttpApiGroup.make("workspace")
  .add(
    HttpApiEndpoint.get(
      "listWorkspaces",
      "/api/organizations/:tenantId/workspaces",
      {
        params: tenantParams,
        success: Schema.Array(TeamSchema),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "createWorkspace",
      "/api/organizations/:tenantId/workspaces",
      {
        params: tenantParams,
        payload: Schema.Struct({ name: ApiName }),
        success: TeamSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get(
      "listWorkspaceMembers",
      "/api/organizations/:tenantId/workspaces/:workspaceId/members",
      {
        params: { tenantId: ApiId, workspaceId: ApiId },
        success: Schema.Array(MemberWithProfileSchema),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get(
      "getWorkspace",
      "/api/organizations/:tenantId/workspaces/:id",
      {
        params: resourceParams,
        success: TeamSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.patch(
      "updateWorkspace",
      "/api/organizations/:tenantId/workspaces/:id",
      {
        params: resourceParams,
        payload: Schema.Struct({ name: ApiName }),
        success: TeamSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.delete(
      "deleteWorkspace",
      "/api/organizations/:tenantId/workspaces/:id",
      {
        params: resourceParams,
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "assignWorkspaceMember",
      "/api/organizations/:tenantId/workspaces/:id/members",
      {
        params: resourceParams,
        payload: Schema.Struct({ userId: ApiId }),
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.delete(
      "unassignWorkspaceMember",
      "/api/organizations/:tenantId/workspaces/:id/members/:userId",
      {
        params: { tenantId: ApiId, id: ApiId, userId: ApiId },
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .middleware(Authentication);

const membersGroup = HttpApiGroup.make("members")
  .add(
    HttpApiEndpoint.get(
      "listMembers",
      "/api/organizations/:tenantId/members",
      {
        params: tenantParams,
        success: Schema.Array(MemberWithProfileSchema),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.patch(
      "updateMember",
      "/api/organizations/:tenantId/members/:id",
      {
        params: resourceParams,
        payload: Schema.Struct({ role: ApiRoleSchema }),
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.delete(
      "removeMember",
      "/api/organizations/:tenantId/members/:id",
      {
        params: resourceParams,
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "createInvitation",
      "/api/organizations/:tenantId/invitations",
      {
        params: tenantParams,
        payload: Schema.Struct({
          email: Schema.String.pipe(
            Schema.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)),
          ),
          role: ApiRoleSchema.pipe(
            Schema.withDecodingDefaultType(Effect.succeed("member" as const)),
          ),
          workspaceId: Schema.optional(ApiId),
          resend: Schema.optional(Schema.Boolean),
        }),
        success: InvitationSchema,
        error: errors,
      },
    ),
  )
  .middleware(Authentication);

const invitesGroup = HttpApiGroup.make("invites")
  .add(
    HttpApiEndpoint.get(
      "listInvitations",
      "/api/organizations/:tenantId/invitations",
      {
        params: tenantParams,
        success: Schema.Array(InvitationSchema),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "revokeInvitation",
      "/api/organizations/:tenantId/invitations/:id/revoke",
      {
        params: resourceParams,
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post("acceptInvitation", "/api/invitations/:id/accept", {
      params: idParams,
      success: ApiOkSchema,
      error: errors,
    }),
  )
  .middleware(Authentication);

const permissionsGroup = HttpApiGroup.make("permissions")
  .add(
    HttpApiEndpoint.get(
      "getPermissions",
      "/api/organizations/:tenantId/permissions",
      {
        params: tenantParams,
        success: Schema.Struct({
          admin: Schema.Boolean,
          owner: Schema.Boolean,
        }),
        error: errors,
      },
    ),
  )
  .middleware(Authentication);

const creditsGroup = HttpApiGroup.make("credits")
  .add(
    HttpApiEndpoint.get(
      "getCreditAccount",
      "/api/organizations/:tenantId/credits",
      {
        params: tenantParams,
        success: CreditAccountSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get(
      "getCreditLedger",
      "/api/organizations/:tenantId/credits/ledger",
      {
        params: tenantParams,
        success: Schema.Array(LedgerEntrySchema),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get("getUsage", "/api/organizations/:tenantId/usage", {
      params: tenantParams,
      success: Schema.Array(UsageRecordSchema),
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.post(
      "reserveCredits",
      "/api/organizations/:tenantId/credits/reservations",
      {
        params: tenantParams,
        payload: ReserveCredits,
        success: ReservationSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "commitCredits",
      "/api/organizations/:tenantId/credits/reservations/:id/commit",
      {
        params: resourceParams,
        payload: CommitCredits,
        success: CreditAccountSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "releaseCredits",
      "/api/organizations/:tenantId/credits/reservations/:id/release",
      {
        params: resourceParams,
        success: CreditAccountSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.patch(
      "setSpendCap",
      "/api/organizations/:tenantId/credits/cap",
      {
        params: tenantParams,
        payload: Schema.Struct({
          amount: Schema.NullOr(
            Schema.Finite.pipe(
              Schema.check(Schema.isInt()),
              Schema.check(Schema.isGreaterThan(0)),
              Schema.check(
                Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
              ),
            ),
          ),
        }),
        success: CreditAccountSchema,
        error: errors,
      },
    ),
  )
  .middleware(Authentication);

const featuresGroup = HttpApiGroup.make("features")
  .add(
    HttpApiEndpoint.get(
      "listFeatures",
      "/api/organizations/:tenantId/features",
      {
        params: tenantParams,
        success: Schema.Array(FeatureSchema),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "createFeature",
      "/api/organizations/:tenantId/features",
      {
        params: tenantParams,
        payload: CreateFeature,
        success: FeatureSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "voteFeature",
      "/api/organizations/:tenantId/features/:id/vote",
      {
        params: resourceParams,
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.patch(
      "setFeatureStatus",
      "/api/organizations/:tenantId/features/:id",
      {
        params: resourceParams,
        payload: UpdateFeatureStatus,
        success: FeatureSchema,
        error: errors,
      },
    ),
  )
  .middleware(Authentication);

const notificationsGroup = HttpApiGroup.make("notifications")
  .add(
    HttpApiEndpoint.patch(
      "readNotification",
      "/api/organizations/:tenantId/notifications/:id",
      {
        params: resourceParams,
        payload: Schema.Struct({ read: Schema.Boolean }),
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .middleware(Authentication);

const billingGroup = HttpApiGroup.make("billing")
  .add(
    HttpApiEndpoint.get(
      "getSubscription",
      "/api/organizations/:tenantId/subscription",
      {
        params: tenantParams,
        success: Schema.Array(SubscriptionPublicSchema),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get(
      "getBillingCapabilities",
      "/api/organizations/:tenantId/billing/capabilities",
      {
        params: tenantParams,
        success: BillingCapabilities,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "checkout",
      "/api/organizations/:tenantId/billing/checkout",
      {
        params: tenantParams,
        success: Schema.Struct({ url: Schema.String }),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "portal",
      "/api/organizations/:tenantId/billing/portal",
      {
        params: tenantParams,
        success: Schema.Struct({ url: Schema.String }),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "topup",
      "/api/organizations/:tenantId/billing/topup",
      {
        params: tenantParams,
        success: Schema.Struct({ url: Schema.String }),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get(
      "getRecharge",
      "/api/organizations/:tenantId/billing/recharge",
      {
        params: tenantParams,
        success: BillingPreferenceAdminSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.patch(
      "updateRecharge",
      "/api/organizations/:tenantId/billing/recharge",
      {
        params: tenantParams,
        payload: UpdateRechargeInput,
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get(
      "getStripePublicKey",
      "/api/organizations/:tenantId/billing/public-key",
      {
        params: tenantParams,
        success: Schema.Struct({ key: Schema.NullOr(Schema.String) }),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get(
      "billingHistory",
      "/api/organizations/:tenantId/billing/history",
      {
        params: tenantParams,
        success: Schema.Array(BillingInvoiceSchema),
        error: errors,
      },
    ),
  )
  .middleware(Authentication);

const jobsGroup = HttpApiGroup.make("jobs")
  .add(
    HttpApiEndpoint.post(
      "drainJobs",
      "/api/organizations/:tenantId/jobs/drain",
      {
        params: tenantParams,
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get("listJobs", "/api/organizations/:tenantId/jobs", {
      params: tenantParams,
      success: Schema.Array(DomainEventSchema),
      error: errors,
    }),
  )
  .middleware(Authentication);

const feedbackPublicGroup = HttpApiGroup.make("feedbackPublic")
  .add(
    HttpApiEndpoint.get("listFeedback", "/api/feedback", {
      success: Schema.Array(FeedbackSchema),
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.get(
      "listFeedbackComments",
      "/api/feedback/:id/comments",
      {
        params: idParams,
        success: Schema.Array(FeedbackCommentSchema),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get("getEmailFeedbackSession", "/v1/email/feedback", {
      query: EmailFeedbackSessionQuerySchema,
      success: EmailFeedbackSessionResponseSchema,
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.post("submitEmailFeedback", "/v1/email/feedback", {
      payload: SubmitEmailFeedbackInput,
      success: SubmitEmailFeedbackResponseSchema,
      error: errors,
    }),
  );

const feedbackGroup = HttpApiGroup.make("feedback")
  .add(
    HttpApiEndpoint.get("getFeedbackAccess", "/api/feedback/access", {
      success: Schema.Struct({ canModerate: Schema.Boolean }),
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.post("createFeedback", "/api/feedback", {
      payload: CreateFeedback,
      success: FeedbackSchema,
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.post("voteFeedback", "/api/feedback/:id/vote", {
      params: idParams,
      success: ApiOkSchema,
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.delete("unvoteFeedback", "/api/feedback/:id/vote", {
      params: idParams,
      success: ApiOkSchema,
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.patch("feedbackStatus", "/api/feedback/:id", {
      params: idParams,
      payload: Schema.Struct({
        status: Schema.Literals([
          "open",
          "planned",
          "in_progress",
          "done",
          "declined",
        ]),
      }),
      success: ApiOkSchema,
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.post("commentFeedback", "/api/feedback/:id/comments", {
      params: idParams,
      payload: Schema.Struct({
        body: Schema.String.pipe(
          Schema.check(Schema.isMinLength(1)),
          Schema.check(Schema.isMaxLength(10000)),
        ),
      }),
      success: FeedbackCommentSchema,
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.post("submitFeedbackReport", "/api/feedback/reports", {
      payload: SubmitFeedbackReportInput,
      success: FeedbackReportSchema,
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.post("upsertFeedbackRating", "/api/feedback/ratings", {
      payload: UpsertFeedbackRatingInput,
      success: FeedbackRatingSchema,
      error: errors,
    }),
  )
  .middleware(Authentication);

const emailGroup = HttpApiGroup.make("email")
  .add(
    HttpApiEndpoint.get(
      "getEmailDeliveryStatus",
      "/api/organizations/:tenantId/email/delivery",
      {
        params: tenantParams,
        success: EmailDeliveryStatusSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get(
      "emailPreviews",
      "/api/organizations/:tenantId/email/previews",
      {
        params: tenantParams,
        success: Schema.Array(EmailSendSchema),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get(
      "emailPreferences",
      "/api/organizations/:tenantId/email/preferences",
      {
        params: tenantParams,
        success: Schema.Array(EmailPreferencePublicSchema),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.patch(
      "setEmailPreferences",
      "/api/organizations/:tenantId/email/preferences",
      {
        params: tenantParams,
        payload: Schema.Struct({ subscribed: Schema.Boolean }),
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .middleware(Authentication);

const emailPublicGroup = HttpApiGroup.make("emailPublic").add(
  HttpApiEndpoint.post("unsubscribe", "/api/unsubscribe/:tenantId/:token", {
    params: { tenantId: ApiId, token: ApiId },
    success: ApiOkSchema,
    error: errors,
  }),
);

const keysGroup = HttpApiGroup.make("keys")
  .add(
    HttpApiEndpoint.get("listApiKeys", "/api/organizations/:tenantId/api-keys", {
      params: tenantParams,
      success: Schema.Array(ApiKeyPublicSchema),
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.post(
      "createApiKey",
      "/api/organizations/:tenantId/api-keys",
      {
        params: tenantParams,
        payload: Schema.Struct({
          name: ApiName,
          expiresIn: Schema.Finite.pipe(
            Schema.check(Schema.isInt()),
            Schema.check(Schema.isGreaterThanOrEqualTo(86400)),
            Schema.check(Schema.isLessThanOrEqualTo(31536000)),
          ).pipe(Schema.withDecodingDefaultType(Effect.succeed(2592000))),
          operations: Schema.Array(ApiId).pipe(
            Schema.check(Schema.isMinLength(1)),
          ),
        }),
        success: Schema.Struct({ id: ApiId, key: ApiId }),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.delete(
      "revokeApiKey",
      "/api/organizations/:tenantId/api-keys/:id",
      {
        params: resourceParams,
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .middleware(Authentication);

const modulesPublicGroup = HttpApiGroup.make("modulesPublic").add(
  HttpApiEndpoint.get("getModules", "/api/modules", {
    success: Schema.Array(Schema.String),
    error: errors,
  }),
);

const adminGroup = HttpApiGroup.make("admin")
  .add(
    HttpApiEndpoint.get("adminOrganizations", "/api/admin/organizations", {
      success: Schema.Array(OrganizationSchema),
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.get(
      "getAdminFeedbackSummary",
      "/api/admin/feedback/summary",
      {
        query: Schema.Struct({
          since: Schema.optional(FeedbackSinceWindowSchema),
          redactPii: Schema.optional(QueryBooleanSchema),
        }),
        success: PrivateFeedbackSummaryResponseSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get("listAdminFeedbackItems", "/api/admin/feedback/items", {
      query: Schema.Struct({
        source: Schema.optional(FeedbackHubSourceSchema),
        status: Schema.optional(FeedbackTriageStatusSchema),
        sentiment: Schema.optional(FeedbackSentimentSchema),
        since: Schema.optional(FeedbackSinceWindowSchema),
        q: Schema.optional(
          Schema.String.pipe(Schema.check(Schema.isMaxLength(200))),
        ),
        limit: Schema.optional(QueryLimitSchema),
        cursor: Schema.optional(
          Schema.String.pipe(Schema.check(Schema.isMaxLength(300))),
        ),
        redactPii: Schema.optional(QueryBooleanSchema),
      }),
      success: PrivateFeedbackItemsResponseSchema,
      error: errors,
    }),
  )
  .add(
    HttpApiEndpoint.get(
      "getAdminFeedbackRankings",
      "/api/admin/feedback/rankings",
      {
        query: Schema.Struct({
          since: Schema.optional(FeedbackSinceWindowSchema),
        }),
        success: PrivateFeedbackRankingsResponseSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.patch(
      "updateAdminFeedbackTriage",
      "/api/admin/feedback/items/:source/:id",
      {
        params: {
          source: FeedbackHubSourceSchema,
          id: ApiId,
        },
        payload: FeedbackTriageUpdateRequestSchema,
        success: FeedbackTriageUpdateResponseSchema,
        error: errors,
      },
    ),
  )
  .middleware(Authentication);

const campaignsGroup = HttpApiGroup.make("campaigns")
  .add(
    HttpApiEndpoint.get(
      "listCampaigns",
      "/api/organizations/:tenantId/campaigns",
      {
        params: tenantParams,
        success: Schema.Array(CampaignSchema),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "createCampaign",
      "/api/organizations/:tenantId/campaigns",
      {
        params: tenantParams,
        payload: Schema.Struct({
          name: ApiName,
          trigger: ApiName,
          steps: Schema.Array(
            Schema.Struct({
              delayMs: Schema.Finite.pipe(
                Schema.check(Schema.isInt()),
                Schema.check(Schema.isGreaterThanOrEqualTo(0)),
              ),
              subject: ApiName,
              body: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
            }),
          ).pipe(
            Schema.check(Schema.isMinLength(1)),
            Schema.check(Schema.isMaxLength(20)),
          ),
        }),
        success: CampaignSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "enrollCampaign",
      "/api/organizations/:tenantId/campaigns/:id/enroll",
      {
        params: resourceParams,
        payload: Schema.Struct({
          email: Schema.String.pipe(
            Schema.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)),
          ),
        }),
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "cancelCampaign",
      "/api/organizations/:tenantId/campaigns/:id/cancel",
      {
        params: resourceParams,
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .middleware(Authentication);

const automationsGroup = HttpApiGroup.make("automations")
  .add(
    HttpApiEndpoint.get(
      "listAutomations",
      "/api/organizations/:tenantId/automations",
      {
        params: tenantParams,
        success: Schema.Array(AutomationSchema),
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post(
      "createAutomation",
      "/api/organizations/:tenantId/automations",
      {
        params: tenantParams,
        payload: Schema.Struct({
          ...CreateAutomationInput.fields,
          action: Schema.Literal("notification"),
        }),
        success: AutomationSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.patch(
      "pauseAutomation",
      "/api/organizations/:tenantId/automations/:id",
      {
        params: resourceParams,
        payload: Schema.Struct({ enabled: Schema.Boolean }),
        success: ApiOkSchema,
        error: errors,
      },
    ),
  )
  .add(
    HttpApiEndpoint.get(
      "automationHistory",
      "/api/organizations/:tenantId/automations/:id/runs",
      {
        params: resourceParams,
        success: Schema.Array(AutomationRunSchema),
        error: errors,
      },
    ),
  )
  .middleware(Authentication);

// scaffold:api-groups

export const EdgeApi = HttpApi.make("edge-api").add(
  nativeGroup,
  authGroup,
  healthGroup,
  organizationsGroup,
  workspaceGroup,
  membersGroup,
  invitesGroup,
  permissionsGroup,
  creditsGroup,
  featuresGroup,
  notificationsGroup,
  billingGroup,
  jobsGroup,
  feedbackPublicGroup,
  feedbackGroup,
  emailGroup,
  emailPublicGroup,
  keysGroup,
  modulesPublicGroup,
  adminGroup,
  campaignsGroup,
  automationsGroup,
  // scaffold:api-add
);

export const AppApi = EdgeApi;

export type EdgeClient = HttpApiClient.ForApi<typeof EdgeApi>;
export type AppClient = EdgeClient;

export interface EdgeClientOptions {
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: typeof globalThis.fetch;
}
export type AppClientOptions = EdgeClientOptions;

export const makeEdgeClient = (
  baseUrl: string,
  options?: EdgeClientOptions,
): Effect.Effect<EdgeClient> => {
  const clientLayer = options?.fetch
    ? FetchHttpClient.layer.pipe(
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, options.fetch)),
      )
    : FetchHttpClient.layer;
  const headers = options?.headers;
  const clientEffect = HttpApiClient.make(EdgeApi, {
    baseUrl,
    ...(headers
      ? {
          transformClient: (client) =>
            HttpClient.mapRequest(client, (request) =>
              HttpClientRequest.setHeaders(request, headers),
            ),
        }
      : {}),
  });
  return Effect.scoped(
    Layer.build(clientLayer).pipe(
      Effect.flatMap((services) => Effect.provide(clientEffect, services)),
    ),
  );
};

export const makeAppClient = makeEdgeClient;

export interface OperationCatalogEntry extends Exposure {
  readonly id: string;
  readonly group: string;
  readonly command: string;
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  readonly path: string;
  readonly description: string;
  readonly access: Access;
  readonly effects: Effects;
  readonly module?: string;
}

const READ: Effects = {
  readOnly: true,
  billable: false,
  destructive: false,
  idempotent: true,
};
const WRITE: Effects = {
  readOnly: false,
  billable: false,
  destructive: false,
  idempotent: false,
};
const WRITE_IDEMPOTENT: Effects = {
  readOnly: false,
  billable: false,
  destructive: false,
  idempotent: true,
};
const DELETE_OP: Effects = {
  readOnly: false,
  billable: false,
  destructive: true,
  idempotent: true,
};

const entry = (
  id: string,
  group: string,
  command: string,
  method: OperationCatalogEntry["method"],
  path: string,
  access: Access,
  effects: Effects,
  extra: Pick<OperationCatalogEntry, "module" | "protocol" | "surfaces"> = {},
): OperationCatalogEntry => ({
  id,
  group,
  command,
  method,
  path,
  description: `${method} ${path}`,
  access,
  effects,
  ...extra,
});

export const operationCatalog: readonly OperationCatalogEntry[] = [
  // native
  entry("nativeBudget", "native", "native budget", "GET", "/api/organizations/:tenantId/native-jobs/:id/budget", "member", READ),
  entry("approveNativeBudget", "native", "native approve", "POST", "/api/organizations/:tenantId/native-jobs/:id/budget/approve", "admin", WRITE_IDEMPOTENT),
  entry("rejectNativeBudget", "native", "native reject", "POST", "/api/organizations/:tenantId/native-jobs/:id/budget/reject", "admin", WRITE),
  entry("reconcileNativeUsage", "native", "native reconcile", "POST", "/api/organizations/:tenantId/native-jobs/:id/budget/reconcile", "admin", WRITE),
  entry("nativeDeliveries", "native", "native deliveries", "GET", "/api/organizations/:tenantId/native-deliveries", "admin", READ),
  entry("replayNativeDelivery", "native", "native replay", "POST", "/api/organizations/:tenantId/native-deliveries/:id/replay", "admin", WRITE),
  entry("requestNativeJob", "native", "native request", "POST", "/api/organizations/:tenantId/native-jobs", "admin", { readOnly: false, billable: true, destructive: false, idempotent: false }),
  entry("getNativeJob", "native", "native status", "GET", "/api/organizations/:tenantId/native-jobs/:id", "member", READ),
  entry("listNativeJobs", "native", "native list", "GET", "/api/organizations/:tenantId/native-jobs", "member", READ),
  entry("cancelNativeJob", "native", "native cancel", "POST", "/api/organizations/:tenantId/native-jobs/:id/cancel", "admin", WRITE),
  // auth
  entry("getCapabilities", "auth", "api capabilities", "GET", "/api/capabilities", "user", READ, { protocol: "capabilities" }),
  entry("identity", "auth", "auth identity", "GET", "/api/identity", "user", READ, { protocol: "identity" }),
  // health
  entry("health", "health", "health", "GET", "/api/health", "public", READ, { protocol: "health" }),
  // organizations
  entry("listOrganizations", "organizations", "org list", "GET", "/api/organizations", "user", READ),
  entry("createOrganization", "organizations", "org create", "POST", "/api/organizations", "user", WRITE),
  entry("bootstrapOrganization", "organizations", "org bootstrap", "POST", "/api/organizations/:tenantId/bootstrap", "admin", WRITE),
  entry("updateOrganization", "organizations", "org update", "PATCH", "/api/organizations/:tenantId", "admin", WRITE),
  entry("deleteOrganization", "organizations", "org delete", "DELETE", "/api/organizations/:tenantId", "owner", DELETE_OP),
  entry("transferOwnership", "organizations", "org transfer", "POST", "/api/organizations/:tenantId/transfer", "owner", WRITE),
  entry("listNotifications", "organizations", "notifications list", "GET", "/api/organizations/:tenantId/notifications", "member", READ),
  entry("listAuditLog", "organizations", "audit list", "GET", "/api/organizations/:tenantId/audit", "admin", READ),
  // workspace
  entry("listWorkspaces", "workspace", "workspace list", "GET", "/api/organizations/:tenantId/workspaces", "member", READ),
  entry("createWorkspace", "workspace", "workspace create", "POST", "/api/organizations/:tenantId/workspaces", "admin", WRITE),
  entry("listWorkspaceMembers", "workspace", "workspace members", "GET", "/api/organizations/:tenantId/workspaces/:workspaceId/members", "member", READ),
  entry("getWorkspace", "workspace", "workspace get", "GET", "/api/organizations/:tenantId/workspaces/:id", "member", READ),
  entry("updateWorkspace", "workspace", "workspace update", "PATCH", "/api/organizations/:tenantId/workspaces/:id", "admin", WRITE),
  entry("deleteWorkspace", "workspace", "workspace delete", "DELETE", "/api/organizations/:tenantId/workspaces/:id", "admin", DELETE_OP),
  entry("assignWorkspaceMember", "workspace", "workspace assign", "POST", "/api/organizations/:tenantId/workspaces/:id/members", "admin", WRITE),
  entry("unassignWorkspaceMember", "workspace", "workspace unassign", "DELETE", "/api/organizations/:tenantId/workspaces/:id/members/:userId", "admin", DELETE_OP),
  // members
  entry("listMembers", "members", "members list", "GET", "/api/organizations/:tenantId/members", "member", READ),
  entry("updateMember", "members", "members role", "PATCH", "/api/organizations/:tenantId/members/:id", "admin", WRITE),
  entry("removeMember", "members", "members remove", "DELETE", "/api/organizations/:tenantId/members/:id", "admin", DELETE_OP),
  entry("createInvitation", "members", "members invite", "POST", "/api/organizations/:tenantId/invitations", "admin", WRITE),
  // invites
  entry("listInvitations", "invites", "invites list", "GET", "/api/organizations/:tenantId/invitations", "admin", READ),
  entry("revokeInvitation", "invites", "invites revoke", "POST", "/api/organizations/:tenantId/invitations/:id/revoke", "admin", WRITE),
  entry("acceptInvitation", "invites", "invites accept", "POST", "/api/invitations/:id/accept", "user", WRITE),
  // permissions
  entry("getPermissions", "permissions", "permissions get", "GET", "/api/organizations/:tenantId/permissions", "member", READ),
  // credits
  entry("getCreditAccount", "credits", "credits balance", "GET", "/api/organizations/:tenantId/credits", "member", READ),
  entry("getCreditLedger", "credits", "credits ledger", "GET", "/api/organizations/:tenantId/credits/ledger", "member", READ),
  entry("getUsage", "credits", "credits usage", "GET", "/api/organizations/:tenantId/usage", "member", READ),
  entry("reserveCredits", "credits", "credits reserve", "POST", "/api/organizations/:tenantId/credits/reservations", "admin", WRITE_IDEMPOTENT),
  entry("commitCredits", "credits", "credits commit", "POST", "/api/organizations/:tenantId/credits/reservations/:id/commit", "admin", { readOnly: false, billable: true, destructive: false, idempotent: true }),
  entry("releaseCredits", "credits", "credits release", "POST", "/api/organizations/:tenantId/credits/reservations/:id/release", "admin", WRITE_IDEMPOTENT),
  entry("setSpendCap", "credits", "credits cap", "PATCH", "/api/organizations/:tenantId/credits/cap", "admin", WRITE),
  // features
  entry("listFeatures", "features", "features list", "GET", "/api/organizations/:tenantId/features", "member", READ),
  entry("createFeature", "features", "features create", "POST", "/api/organizations/:tenantId/features", "member", WRITE),
  entry("voteFeature", "features", "features vote", "POST", "/api/organizations/:tenantId/features/:id/vote", "member", WRITE),
  entry("setFeatureStatus", "features", "features status", "PATCH", "/api/organizations/:tenantId/features/:id", "admin", WRITE),
  // notifications
  entry("readNotification", "notifications", "notifications read", "PATCH", "/api/organizations/:tenantId/notifications/:id", "member", WRITE),
  // billing
  entry("getSubscription", "billing", "billing subscription", "GET", "/api/organizations/:tenantId/subscription", "member", READ),
  entry("getBillingCapabilities", "billing", "billing capabilities", "GET", "/api/organizations/:tenantId/billing/capabilities", "member", READ),
  entry("checkout", "billing", "billing checkout", "POST", "/api/organizations/:tenantId/billing/checkout", "admin", WRITE),
  entry("portal", "billing", "billing portal", "POST", "/api/organizations/:tenantId/billing/portal", "admin", WRITE),
  entry("topup", "billing", "billing topup", "POST", "/api/organizations/:tenantId/billing/topup", "admin", WRITE),
  entry("getRecharge", "billing", "billing recharge", "GET", "/api/organizations/:tenantId/billing/recharge", "admin", READ),
  entry("updateRecharge", "billing", "billing recharge-settings", "PATCH", "/api/organizations/:tenantId/billing/recharge", "admin", WRITE),
  entry("getStripePublicKey", "billing", "billing public-key", "GET", "/api/organizations/:tenantId/billing/public-key", "member", READ),
  entry("billingHistory", "billing", "billing history", "GET", "/api/organizations/:tenantId/billing/history", "admin", READ),
  // jobs
  entry("drainJobs", "jobs", "jobs drain", "POST", "/api/organizations/:tenantId/jobs/drain", "admin", WRITE),
  entry("listJobs", "jobs", "jobs list", "GET", "/api/organizations/:tenantId/jobs", "admin", READ),
  // feedbackPublic
  entry("listFeedback", "feedbackPublic", "feedback list", "GET", "/api/feedback", "public", READ),
  entry("listFeedbackComments", "feedbackPublic", "feedback comments", "GET", "/api/feedback/:id/comments", "public", READ),
  entry("getEmailFeedbackSession", "feedbackPublic", "feedback email-session", "GET", "/v1/email/feedback", "public", READ, { protocol: "email-feedback" }),
  entry("submitEmailFeedback", "feedbackPublic", "feedback email-submit", "POST", "/v1/email/feedback", "public", WRITE_IDEMPOTENT, { protocol: "email-feedback" }),
  // feedback
  entry("getFeedbackAccess", "feedback", "feedback access", "GET", "/api/feedback/access", "user", READ),
  entry("createFeedback", "feedback", "feedback create", "POST", "/api/feedback", "user", WRITE),
  entry("voteFeedback", "feedback", "feedback vote", "POST", "/api/feedback/:id/vote", "user", WRITE),
  entry("unvoteFeedback", "feedback", "feedback unvote", "DELETE", "/api/feedback/:id/vote", "user", DELETE_OP),
  entry("feedbackStatus", "feedback", "feedback status", "PATCH", "/api/feedback/:id", "systemAdmin", WRITE),
  entry("commentFeedback", "feedback", "feedback comment", "POST", "/api/feedback/:id/comments", "user", WRITE),
  entry("submitFeedbackReport", "feedback", "feedback report", "POST", "/api/feedback/reports", "user", WRITE),
  entry("upsertFeedbackRating", "feedback", "feedback rate", "POST", "/api/feedback/ratings", "user", WRITE_IDEMPOTENT),
  // email
  entry("getEmailDeliveryStatus", "email", "email status", "GET", "/api/organizations/:tenantId/email/delivery", "admin", READ),
  entry("emailPreviews", "email", "email previews", "GET", "/api/organizations/:tenantId/email/previews", "admin", READ),
  entry("emailPreferences", "email", "email preferences", "GET", "/api/organizations/:tenantId/email/preferences", "member", READ),
  entry("setEmailPreferences", "email", "email subscribe", "PATCH", "/api/organizations/:tenantId/email/preferences", "member", WRITE),
  // emailPublic
  entry("unsubscribe", "emailPublic", "email unsubscribe", "POST", "/api/unsubscribe/:tenantId/:token", "public", WRITE_IDEMPOTENT, { protocol: "unsubscribe" }),
  // keys
  entry("listApiKeys", "keys", "keys list", "GET", "/api/organizations/:tenantId/api-keys", "admin", READ),
  entry("createApiKey", "keys", "keys create", "POST", "/api/organizations/:tenantId/api-keys", "admin", WRITE),
  entry("revokeApiKey", "keys", "keys revoke", "DELETE", "/api/organizations/:tenantId/api-keys/:id", "admin", DELETE_OP),
  // modulesPublic
  entry("getModules", "modulesPublic", "modules list", "GET", "/api/modules", "public", READ),
  // admin
  entry("adminOrganizations", "admin", "admin organizations", "GET", "/api/admin/organizations", "systemAdmin", READ, { module: "admin" }),
  entry("getAdminFeedbackSummary", "admin", "admin feedback-summary", "GET", "/api/admin/feedback/summary", "systemAdmin", READ),
  entry("listAdminFeedbackItems", "admin", "admin feedback-items", "GET", "/api/admin/feedback/items", "systemAdmin", READ),
  entry("getAdminFeedbackRankings", "admin", "admin feedback-rankings", "GET", "/api/admin/feedback/rankings", "systemAdmin", READ),
  entry("updateAdminFeedbackTriage", "admin", "admin feedback-triage", "PATCH", "/api/admin/feedback/items/:source/:id", "systemAdmin", WRITE_IDEMPOTENT),
  // campaigns
  entry("listCampaigns", "campaigns", "campaigns list", "GET", "/api/organizations/:tenantId/campaigns", "admin", READ, { module: "campaigns" }),
  entry("createCampaign", "campaigns", "campaigns create", "POST", "/api/organizations/:tenantId/campaigns", "admin", WRITE, { module: "campaigns" }),
  entry("enrollCampaign", "campaigns", "campaigns enroll", "POST", "/api/organizations/:tenantId/campaigns/:id/enroll", "admin", WRITE, { module: "campaigns" }),
  entry("cancelCampaign", "campaigns", "campaigns cancel", "POST", "/api/organizations/:tenantId/campaigns/:id/cancel", "admin", WRITE, { module: "campaigns" }),
  // automations
  entry("listAutomations", "automations", "automations list", "GET", "/api/organizations/:tenantId/automations", "admin", READ, { module: "automations" }),
  entry("createAutomation", "automations", "automations create", "POST", "/api/organizations/:tenantId/automations", "admin", WRITE, { module: "automations" }),
  entry("pauseAutomation", "automations", "automations pause", "PATCH", "/api/organizations/:tenantId/automations/:id", "admin", WRITE, { module: "automations" }),
  entry("automationHistory", "automations", "automations history", "GET", "/api/organizations/:tenantId/automations/:id/runs", "admin", READ, { module: "automations" }),
  // scaffold:catalog
];

export interface McpToolDefinition {
  readonly operation: string;
  readonly module?: string;
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly destructiveHint: boolean;
    readonly idempotentHint: boolean;
    readonly openWorldHint: boolean;
  };
  readonly effects: Effects;
  readonly name: string;
  readonly description: string;
  readonly path: string;
  readonly method: string;
  readonly inputSchema: {
    readonly type: "object";
    readonly properties: Readonly<Record<string, Schema.JsonObject>>;
    readonly required: readonly string[];
    readonly additionalProperties: false;
  };
}

// Only the parts of the generated OpenAPI document that MCP tool derivation reads.
const OpenApiParameterSpec = Schema.Struct({
  in: Schema.String,
  name: Schema.String,
  required: Schema.optionalKey(Schema.Boolean),
  schema: Schema.optionalKey(Schema.JsonObject),
});

const OpenApiOperationSpec = Schema.Struct({
  operationId: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  parameters: Schema.optionalKey(Schema.Array(OpenApiParameterSpec)),
  requestBody: Schema.optionalKey(
    Schema.Struct({
      content: Schema.optionalKey(
        Schema.Struct({
          "application/json": Schema.optionalKey(
            Schema.Struct({ schema: Schema.optionalKey(Schema.JsonObject) }),
          ),
        }),
      ),
    }),
  ),
});

const OpenApiDocumentSpec = Schema.Struct({
  paths: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Record(Schema.String, OpenApiOperationSpec),
    ),
  ),
  components: Schema.optionalKey(
    Schema.Struct({
      schemas: Schema.optionalKey(
        Schema.Record(Schema.String, Schema.JsonObject),
      ),
    }),
  ),
});

const dereferenceSchema = (
  schema: Schema.JsonObject,
  components: Readonly<Record<string, Schema.JsonObject>>,
  seen: ReadonlySet<string> = new Set(),
): Schema.JsonObject => {
  const ref = schema.$ref;
  if (typeof ref === "string" && ref.startsWith("#/components/schemas/")) {
    const key = ref.slice("#/components/schemas/".length);
    if (!seen.has(key)) {
      const target = components[key];
      if (target) {
        const nextSeen = new Set(seen);
        nextSeen.add(key);
        return dereferenceSchema(target, components, nextSeen);
      }
    }
  }
  const result: Record<string, Schema.Json> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (isJsonObject(value)) {
      result[key] = dereferenceSchema(value, components, seen);
    } else if (isReadonlyArray(value)) {
      result[key] = value.map((item) =>
        isJsonObject(item) ? dereferenceSchema(item, components, seen) : item,
      );
    } else if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
};

/** Derive MCP tool definitions dynamically from EdgeApi + operationCatalog without generated JSON files. */
export const deriveMcpTools = (
  catalog: readonly OperationCatalogEntry[] = operationCatalog,
): readonly McpToolDefinition[] => {
  const raw = OpenApi.fromApi(EdgeApi);
  const spec = Schema.decodeUnknownSync(OpenApiDocumentSpec)(raw);
  const components = spec.components?.schemas ?? {};
  const byId = new Map(catalog.map((item) => [item.id, item]));
  const tools: McpToolDefinition[] = [];

  for (const [path, methods] of Object.entries(spec.paths ?? {})) {
    for (const [method, operation] of Object.entries(methods)) {
      if (!operation.operationId || operation.operationId === "health.health") {
        continue;
      }
      const id = operation.operationId.split(".").at(-1);
      if (!id) continue;
      const meta = byId.get(id);
      if (!meta || !exposed(meta, "mcp")) continue;

      const parameters = (operation.parameters ?? []).filter(
        (param) => param.in === "path" || param.in === "query",
      );
      const bodySchema =
        operation.requestBody?.content?.["application/json"]?.schema;
      const properties: Record<string, Schema.JsonObject> = {};
      for (const param of parameters) {
        properties[param.name] = param.schema
          ? dereferenceSchema(param.schema, components)
          : { type: "string" };
      }
      if (bodySchema) {
        properties.body = dereferenceSchema(bodySchema, components);
      }

      const required = [
        ...parameters
          .filter((param) => param.required)
          .map((param) => param.name),
        ...(bodySchema ? ["body"] : []),
      ];

      tools.push({
        operation: id,
        ...(meta.module ? { module: meta.module } : {}),
        annotations: {
          readOnlyHint: meta.effects.readOnly,
          destructiveHint: meta.effects.destructive,
          idempotentHint: meta.effects.idempotent,
          openWorldHint: true,
        },
        effects: meta.effects,
        name: operation.operationId.replaceAll(".", "_"),
        description: operation.description ?? `${method.toUpperCase()} ${path}`,
        path,
        method: method.toUpperCase(),
        inputSchema: {
          type: "object",
          properties,
          required,
          additionalProperties: false,
        },
      });
    }
  }

  return tools;
};

export type { Access, Effects, Exposure, Surface };
