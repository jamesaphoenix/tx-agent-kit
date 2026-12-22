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
} from "@tx-agent-kit/feedback";
import { Organizations } from "@tx-agent-kit/organization";
import { OrganizationSchema } from "@tx-agent-kit/organization/api";
import { Effect, Schema } from "effect";
import { inControl } from "../context";
import {
  getPrivateFeedbackRankings,
  getPrivateFeedbackSummary,
  listPrivateFeedbackItems,
  updatePrivateFeedbackTriage,
} from "../feedback-hub";
import { op } from "../operation";
import { Empty, ID, signedIn, systemAdmin } from "./shared";

export const adminOperations = {
  adminOrganizations: op(
    "adminOrganizations",
    "admin organizations",
    "GET",
    "/api/admin/organizations",
    Empty,
    Schema.Array(OrganizationSchema),
    signedIn((c) =>
      Effect.gen(function* () {
        yield* systemAdmin(c);
        return yield* inControl(
          c.env,
          Organizations.use((s) => s.listAllOrganizations(100)),
          Organizations.Live,
        );
      }),
    ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      access: "systemAdmin",
      module: "admin",
    },
  ),
  getAdminFeedbackSummary: op(
    "getAdminFeedbackSummary",
    "admin feedback-summary",
    "GET",
    "/api/admin/feedback/summary",
    Schema.Struct({
      since: Schema.optional(FeedbackSinceWindowSchema),
      redactPii: Schema.optional(Schema.Boolean),
    }),
    PrivateFeedbackSummaryResponseSchema,
    signedIn((c, i) =>
      Effect.gen(function* () {
        yield* systemAdmin(c);
        return yield* getPrivateFeedbackSummary(c.env, {
          since: i.since,
          redactPii: i.redactPii,
        });
      }),
    ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      access: "systemAdmin",
      group: "admin",
    },
  ),
  listAdminFeedbackItems: op(
    "listAdminFeedbackItems",
    "admin feedback-items",
    "GET",
    "/api/admin/feedback/items",
    Schema.Struct({
      source: Schema.optional(FeedbackHubSourceSchema),
      status: Schema.optional(FeedbackTriageStatusSchema),
      sentiment: Schema.optional(FeedbackSentimentSchema),
      since: Schema.optional(FeedbackSinceWindowSchema),
      q: Schema.optional(
        Schema.String.pipe(Schema.check(Schema.isMaxLength(200))),
      ),
      limit: Schema.optional(
        Schema.Finite.pipe(
          Schema.check(Schema.isInt()),
          Schema.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
        ),
      ),
      cursor: Schema.optional(
        Schema.String.pipe(Schema.check(Schema.isMaxLength(300))),
      ),
      redactPii: Schema.optional(Schema.Boolean),
    }),
    PrivateFeedbackItemsResponseSchema,
    signedIn((c, i) =>
      Effect.gen(function* () {
        yield* systemAdmin(c);
        return yield* listPrivateFeedbackItems(c.env, {
          source: i.source,
          status: i.status,
          sentiment: i.sentiment,
          since: i.since,
          q: i.q,
          limit: i.limit,
          cursor: i.cursor,
          redactPii: i.redactPii,
        });
      }),
    ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      access: "systemAdmin",
      group: "admin",
    },
  ),
  getAdminFeedbackRankings: op(
    "getAdminFeedbackRankings",
    "admin feedback-rankings",
    "GET",
    "/api/admin/feedback/rankings",
    Schema.Struct({
      since: Schema.optional(FeedbackSinceWindowSchema),
    }),
    PrivateFeedbackRankingsResponseSchema,
    signedIn((c, i) =>
      Effect.gen(function* () {
        yield* systemAdmin(c);
        return yield* getPrivateFeedbackRankings(c.env, {
          since: i.since,
        });
      }),
    ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      access: "systemAdmin",
      group: "admin",
    },
  ),
  updateAdminFeedbackTriage: op(
    "updateAdminFeedbackTriage",
    "admin feedback-triage",
    "PATCH",
    "/api/admin/feedback/items/:source/:id",
    Schema.Struct({
      source: FeedbackHubSourceSchema,
      id: ID,
      ...FeedbackTriageUpdateRequestSchema.fields,
    }),
    FeedbackTriageUpdateResponseSchema,
    signedIn((c, i) =>
      Effect.gen(function* () {
        yield* systemAdmin(c);
        return yield* updatePrivateFeedbackTriage(c.env, {
          source: i.source,
          id: i.id,
          patch: {
            ...(i.status !== undefined ? { status: i.status } : {}),
            ...(i.triageNote !== undefined ? { triageNote: i.triageNote } : {}),
            ...(i.linearIssueUrl !== undefined
              ? { linearIssueUrl: i.linearIssueUrl }
              : {}),
          },
          updatedBy: c.actor.userId,
        });
      }),
    ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      access: "systemAdmin",
      group: "admin",
    },
  ),
};
