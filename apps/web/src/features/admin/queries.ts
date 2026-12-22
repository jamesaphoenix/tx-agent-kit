import {
  EdgeApi,
  FeedbackHubSourceSchema,
  FeedbackSentimentSchema,
  FeedbackSinceWindowSchema,
  FeedbackTriageStatusSchema,
} from "@tx-agent-kit/application/api";
import { Layer, Option, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import { AdminFeedbackTag, AdminTag } from "@/lib/query-tags";

const decodeSource = Schema.decodeUnknownOption(FeedbackHubSourceSchema);
const decodeStatus = Schema.decodeUnknownOption(FeedbackTriageStatusSchema);
const decodeSentiment = Schema.decodeUnknownOption(FeedbackSentimentSchema);

export class AdminOrganizationsQuery extends UiHttpApi.QueryService<AdminOrganizationsQuery>()(
  "admin/Organizations",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "admin",
    endpoint: "adminOrganizations",
    staleTime: "30 seconds",
    tags: [AdminTag],
  },
) {}

export class AdminFeedbackSummaryQuery extends UiHttpApi.QueryService<AdminFeedbackSummaryQuery>()(
  "adminFeedback/Summary",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "admin",
    endpoint: "getAdminFeedbackSummary",
    args: {
      since: FeedbackSinceWindowSchema,
      redactPii: Schema.Boolean,
    },
    request: ({ since, redactPii }) => ({
      query: { since, redactPii },
    }),
    staleTime: "15 seconds",
    tags: [AdminFeedbackTag],
  },
) {}

export class AdminFeedbackItemsQuery extends UiHttpApi.QueryService<AdminFeedbackItemsQuery>()(
  "adminFeedback/Items",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "admin",
    endpoint: "listAdminFeedbackItems",
    args: {
      since: FeedbackSinceWindowSchema,
      source: Schema.String,
      status: Schema.String,
      sentiment: Schema.String,
      q: Schema.String,
      cursor: Schema.optional(Schema.String),
      redactPii: Schema.Boolean,
    },
    request: ({ since, source, status, sentiment, q, cursor, redactPii }) => {
      const sourceOpt = source ? decodeSource(source) : Option.none();
      const statusOpt = status ? decodeStatus(status) : Option.none();
      const sentimentOpt = sentiment ? decodeSentiment(sentiment) : Option.none();
      const trimmedQ = q.trim();
      return {
        query: {
          since,
          cursor,
          redactPii,
          ...(Option.isSome(sourceOpt) ? { source: sourceOpt.value } : {}),
          ...(Option.isSome(statusOpt) ? { status: statusOpt.value } : {}),
          ...(Option.isSome(sentimentOpt)
            ? { sentiment: sentimentOpt.value }
            : {}),
          ...(trimmedQ.length > 0 ? { q: trimmedQ } : {}),
        },
      };
    },
    staleTime: "15 seconds",
    tags: [AdminFeedbackTag],
  },
) {}

export class AdminFeedbackRankingsQuery extends UiHttpApi.QueryService<AdminFeedbackRankingsQuery>()(
  "adminFeedback/Rankings",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "admin",
    endpoint: "getAdminFeedbackRankings",
    args: {
      since: FeedbackSinceWindowSchema,
    },
    request: ({ since }) => ({ query: { since } }),
    staleTime: "30 seconds",
    tags: [AdminFeedbackTag],
  },
) {}

export class UpdateAdminFeedbackTriageCommand extends UiHttpApi.CommandService<UpdateAdminFeedbackTriageCommand>()(
  "adminFeedback/UpdateTriage",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "admin",
    endpoint: "updateAdminFeedbackTriage",
    invalidates: () => [AdminFeedbackTag],
  },
) {}

export const AdminLayer = Layer.mergeAll(
  AdminOrganizationsQuery.layer,
  AdminFeedbackSummaryQuery.layer,
  AdminFeedbackItemsQuery.layer,
  AdminFeedbackRankingsQuery.layer,
  UpdateAdminFeedbackTriageCommand.layer,
);
