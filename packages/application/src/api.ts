import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApi, HttpApiClient } from "effect/http-api";
import { adminContracts, adminGroup } from "./features/admin/contract";
import { keysContracts, keysGroup } from "./features/api-keys/contract";
import { listAuditLog } from "./features/audit/contract";
import { authContracts, authGroup } from "./features/auth/contract";
import { automationsContracts, automationsGroup } from "./features/automation/contract";
import { billingContracts, billingGroup } from "./features/billing/contract";
import { campaignsContracts, campaignsGroup } from "./features/campaigns/contract";
import { creditsContracts, creditsGroup } from "./features/credits/contract";
import {
  emailContracts,
  emailGroup,
  emailPublicContracts,
  emailPublicGroup,
} from "./features/email/contract";
import { featuresContracts, featuresGroup } from "./features/feature-board/contract";
import {
  feedbackContracts,
  feedbackGroup,
  feedbackPublicContracts,
  feedbackPublicGroup,
} from "./features/feedback/contract";
import { healthContracts, healthGroup } from "./features/health/contract";
import { modulesPublicContracts, modulesPublicGroup } from "./features/modules/contract";
import { nativeContracts, nativeGroup } from "./features/native-jobs/contract";
import {
  listNotifications,
  notificationsContracts,
  notificationsGroup,
} from "./features/notifications/contract";
import {
  invitesContracts,
  invitesGroup,
  membersContracts,
  membersGroup,
  organizationsContracts,
  permissionsContracts,
  permissionsGroup,
  workspaceContracts,
  workspaceGroup,
} from "./features/organization/contract";
import { jobsContracts, jobsGroup } from "./features/outbox/contract";
import { webSettingsContracts, webSettingsGroup } from "./features/web-settings/contract";
// scaffold:api-imports
import {
  refuseUnknownFields,
  signedInGroup,
  type OperationContract,
} from "./platform/contract";
import { mcpTools, type McpToolDefinition } from "./platform/mcp-tools";

export {
  BillingPreferenceAdminSchema,
  SubscriptionPublicSchema,
  type BillingCapabilitiesValue,
  type BillingInvoice,
  type BillingPreferenceAdmin,
} from "@domains/billing/api";
export {
  LedgerEntrySchema,
  MeteredActionPublicSchema,
  type LedgerEntryRecord,
} from "@domains/credits/api";
export { EmailPreferencePublicSchema } from "@domains/email/api";
export { FeatureSchema } from "@domains/feature-board/api";
export {
  EmailFeedbackSessionResponseSchema,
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
  SubmitEmailFeedbackInput,
  SubmitFeedbackReportInput,
  UpsertFeedbackRatingInput,
} from "@domains/feedback/api";
export {
  NativeJobSchema,
  NativeJobTargetSchema,
  type NativeJobRow,
} from "@domains/native-jobs/api";
export { OrganizationSummary } from "@domains/organization/api";
export { EventDeliveryPublicSchema } from "@domains/outbox/api";
export { readEveryPage } from "@tx-agent-kit/query";
export { AppHttpErrors } from "@tx-agent-kit/runtime/errors";
// scaffold:api-exports
export { CapabilitySchema, type CapabilityRecord } from "./features/auth/contract";
export type { WebSettings } from "./features/web-settings/contract";
export { MemberWithProfileSchema } from "./features/organization/contract";
export {
  ApiId,
  ApiOkSchema,
  Authentication,
  NoFields,
  Principal,
  RequestValidation,
  type ApiPrincipal,
} from "./platform/contract";
export type { McpToolDefinition } from "./platform/mcp-tools";
export { RequestTargetError, requestTarget, type RequestFields } from "./platform/request";
export type { Access, Effects, Exposure, Surface } from "./platform/policy";

// These two reads have always been served under `organizations`; their features own them.
const organizationsGroupContracts = [
  ...organizationsContracts,
  listNotifications,
  listAuditLog,
] as const;

export const EdgeApi = HttpApi.make("edge-api")
  .add(
    nativeGroup,
    authGroup,
    healthGroup,
    signedInGroup("organizations", organizationsGroupContracts),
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
    webSettingsGroup,
    adminGroup,
    campaignsGroup,
    automationsGroup,
    // scaffold:api-groups
  )
  .annotate(HttpApi.QueryParseOptions, refuseUnknownFields)
  .annotate(HttpApi.PayloadParseOptions, refuseUnknownFields);

/** Every operation, in the order the API, CLI and generated references list them. */
const contracts: readonly OperationContract[] = [
  ...nativeContracts,
  ...authContracts,
  ...healthContracts,
  ...organizationsGroupContracts,
  ...workspaceContracts,
  ...membersContracts,
  ...invitesContracts,
  ...permissionsContracts,
  ...creditsContracts,
  ...featuresContracts,
  ...notificationsContracts,
  ...billingContracts,
  ...jobsContracts,
  ...feedbackPublicContracts,
  ...feedbackContracts,
  ...emailContracts,
  ...emailPublicContracts,
  ...keysContracts,
  ...modulesPublicContracts,
  ...webSettingsContracts,
  ...adminContracts,
  ...campaignsContracts,
  ...automationsContracts,
  // scaffold:api-contracts
];

export interface OperationCatalogEntry extends OperationContract {
  readonly description: string;
}

export const operationCatalog: readonly OperationCatalogEntry[] = contracts.map((item) => ({
  id: item.id,
  group: item.group,
  command: item.command,
  method: item.method,
  path: item.path,
  description: `${item.method} ${item.path}`,
  access: item.access,
  effects: item.effects,
  ...(item.module !== undefined ? { module: item.module } : {}),
  ...(item.protocol !== undefined ? { protocol: item.protocol } : {}),
  ...(item.surfaces !== undefined ? { surfaces: item.surfaces } : {}),
}));

export const deriveMcpTools = (
  catalog: readonly OperationCatalogEntry[] = operationCatalog,
): readonly McpToolDefinition[] => mcpTools(EdgeApi, catalog);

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
    ? FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, options.fetch)))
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
