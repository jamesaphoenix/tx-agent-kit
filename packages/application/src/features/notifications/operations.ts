import { Audit } from "@domains/audit";
import { inTenant } from "../../platform/context";
import { implement } from "../../platform/operation";
import { signedIn } from "../../platform/access";
import * as contract from "./contract";

export const notificationsOperations = {
  listNotifications: implement(
    contract.listNotifications,
    signedIn((c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Audit.use((s) => s.notificationsPage(c.actor.userId, i)),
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
