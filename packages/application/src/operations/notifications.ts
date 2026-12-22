import { Audit } from "@tx-agent-kit/audit";
import { Schema } from "effect";
import { inTenant } from "../context";
import { op } from "../operation";
import { ID, Ok, signedIn } from "./shared";
export const notificationsOperations = {
  readNotification: op(
    "readNotification",
    "notifications read",
    "PATCH",
    "/api/organizations/:tenantId/notifications/:id",
    Schema.Struct({ tenantId: ID, id: ID, read: Schema.Boolean }),
    Ok,
    signedIn((c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Audit.use((s) => s.read(c.actor.userId, i.id, i.read)),
        Audit.Live,
      ),
    ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
    },
  ),
};
