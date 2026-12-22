import { Audit, NotificationListQuery } from "@tx-agent-kit/audit";
import { inTenant } from "../../platform/context";
import { implement } from "../../platform/operation";
import { signedIn } from "../../platform/access";
import { listItems } from "../../platform/list";
import * as contract from "./contract";

export const notificationsOperations = {
  listNotifications: implement(
    contract.listNotifications,
    signedIn((c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Audit.use((s) =>
          listItems(i, NotificationListQuery, (query) =>
            s.notificationsPage(c.actor.userId, query),
          ),
        ),
        Audit.Live,
      ),
    ),
  ),
  readNotification: implement(
    contract.readNotification,
    signedIn((c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Audit.use((s) => s.read(c.actor.userId, i.id, i.read)),
        Audit.Live,
      ),
    ),
  ),
};
