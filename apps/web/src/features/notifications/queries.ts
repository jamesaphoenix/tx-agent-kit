import { AppApi } from "@tx-agent-kit/application/api";
import { Layer } from "effect";
import { UiHttpApi } from "effect/ui";
import { AppClient } from "@/lib/app-client";
import { NotificationsTag } from "@/lib/query-tags";

export class NotificationsQuery extends UiHttpApi.QueryService<NotificationsQuery>()(
  "notifications/List",
  {
    api: AppApi,
    client: AppClient,
    group: "organizations",
    endpoint: "listNotifications",
    staleTime: "15 seconds",
    tags: [NotificationsTag],
  },
) {}

export class ReadNotificationCommand extends UiHttpApi.CommandService<ReadNotificationCommand>()(
  "notifications/Read",
  {
    api: AppApi,
    client: AppClient,
    group: "notifications",
    endpoint: "readNotification",
    invalidates: () => [NotificationsTag],
  },
) {}

export const NotificationsLayer = Layer.mergeAll(
  NotificationsQuery.layer,
  ReadNotificationCommand.layer,
);
