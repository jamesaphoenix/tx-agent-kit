import { NotificationListQuery, NotificationSchema } from "@domains/audit/api";
import { Schema } from "effect";
import {
  ApiOkSchema,
  bodyContract,
  listContract,
  READ,
  resourceParams,
  signedInGroup,
  tenantParams,
  WRITE,
} from "../../platform/contract";

export const listNotifications = listContract({
  id: "listNotifications",
  group: "organizations",
  command: "notifications list",
  path: "/api/organizations/:tenantId/notifications",
  access: "member",
  effects: READ,
  params: tenantParams,
  query: NotificationListQuery,
  item: NotificationSchema,
});

export const readNotification = bodyContract("PATCH", {
  id: "readNotification",
  group: "notifications",
  command: "notifications read",
  path: "/api/organizations/:tenantId/notifications/:id",
  access: "member",
  effects: WRITE,
  params: resourceParams,
  body: Schema.Struct({ read: Schema.Boolean }),
  output: ApiOkSchema,
});

export const notificationsContracts = [readNotification] as const;
export const notificationsGroup = signedInGroup("notifications", notificationsContracts);
