import { EdgeApi } from "@tx-agent-kit/application/api";
import { Layer, Schema } from "effect";
import { UiHttpApi } from "effect/ui";
import { EdgeClient } from "@/lib/edge-client";
import { NotificationsTag } from "@/lib/query-tags";

export class NotificationsQuery extends UiHttpApi.QueryService<NotificationsQuery>()(
  "notifications/List",
  {
    api: EdgeApi,
    client: EdgeClient,
    group: "organizations",
    endpoint: "listNotifications",
    args: { tenantId: Schema.String },
    request: ({ tenantId }) => ({ params: { tenantId }, query: {} }),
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

export const NotificationsLayer = Layer.mergeAll(
  NotificationsQuery.layer,
  ReadNotificationCommand.layer,
);
