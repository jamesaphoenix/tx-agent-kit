import {
  FeedbackHubSourceSchema,
  FeedbackSentimentSchema,
  FeedbackSinceWindowSchema,
  FeedbackTriageStatusSchema,
  FeedbackTriageUpdateRequestSchema,
  FeedbackTriageUpdateResponseSchema,
  PrivateFeedbackItemsResponseSchema,
  PrivateFeedbackRankingsResponseSchema,
  PrivateFeedbackSummaryResponseSchema,
} from "@domains/feedback/api";
import { AllOrganizationsListQuery, OrganizationSchema } from "@domains/organization/api";
import { Schema } from "effect";
import {
  ApiId,
  bodyContract,
  READ,
  rootListContract,
  rootQueryContract,
  signedInGroup,
  WRITE_IDEMPOTENT,
} from "../../platform/contract";

export const adminOrganizations = rootListContract({
  id: "adminOrganizations",
  group: "admin",
  command: "admin organizations",
  path: "/api/admin/organizations",
  access: "systemAdmin",
  effects: READ,
  module: "admin",
  query: AllOrganizationsListQuery,
  item: OrganizationSchema,
});

const FeedbackSummaryQuery = Schema.Struct({
  since: Schema.optional(FeedbackSinceWindowSchema),
  redactPii: Schema.optional(Schema.Boolean),
});
const FeedbackItemsQuery = Schema.Struct({
  source: Schema.optional(FeedbackHubSourceSchema),
  status: Schema.optional(FeedbackTriageStatusSchema),
  sentiment: Schema.optional(FeedbackSentimentSchema),
  since: Schema.optional(FeedbackSinceWindowSchema),
  q: Schema.optional(Schema.String.pipe(Schema.check(Schema.isMaxLength(200)))),
  limit: Schema.optional(
    Schema.Finite.pipe(
      Schema.check(Schema.isInt()),
      Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
    ),
  ),
  cursor: Schema.optional(Schema.String.pipe(Schema.check(Schema.isMaxLength(300)))),
  redactPii: Schema.optional(Schema.Boolean),
});

export const getAdminFeedbackSummary = rootQueryContract({
  id: "getAdminFeedbackSummary",
  group: "admin",
  command: "admin feedback-summary",
  path: "/api/admin/feedback/summary",
  access: "systemAdmin",
  effects: READ,
  query: FeedbackSummaryQuery,
  output: PrivateFeedbackSummaryResponseSchema,
});

export const listAdminFeedbackItems = rootQueryContract({
  id: "listAdminFeedbackItems",
  group: "admin",
  command: "admin feedback-items",
  path: "/api/admin/feedback/items",
  access: "systemAdmin",
  effects: READ,
  query: FeedbackItemsQuery,
  output: PrivateFeedbackItemsResponseSchema,
});

export const getAdminFeedbackRankings = rootQueryContract({
  id: "getAdminFeedbackRankings",
  group: "admin",
  command: "admin feedback-rankings",
  path: "/api/admin/feedback/rankings",
  access: "systemAdmin",
  effects: READ,
  query: Schema.Struct({
    since: Schema.optional(FeedbackSinceWindowSchema),
  }),
  output: PrivateFeedbackRankingsResponseSchema,
});

export const updateAdminFeedbackTriage = bodyContract("PATCH", {
  id: "updateAdminFeedbackTriage",
  group: "admin",
  command: "admin feedback-triage",
  path: "/api/admin/feedback/items/:source/:id",
  access: "systemAdmin",
  effects: WRITE_IDEMPOTENT,
  params: { source: FeedbackHubSourceSchema, id: ApiId },
  body: FeedbackTriageUpdateRequestSchema,
  output: FeedbackTriageUpdateResponseSchema,
});

export const adminContracts = [
  adminOrganizations,
  getAdminFeedbackSummary,
  listAdminFeedbackItems,
  getAdminFeedbackRankings,
  updateAdminFeedbackTriage,
] as const;
export const adminGroup = signedInGroup("admin", adminContracts);
