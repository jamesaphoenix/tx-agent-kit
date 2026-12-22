import { Organizations } from "@tx-agent-kit/organization";
import { Effect, Schema } from "effect";
import { inControl } from "../context";
import { op } from "../operation";
import { signedIn, Tenant } from "./shared";

export const permissionsOperations = {
  getPermissions: op(
    "getPermissions",
    "permissions get",
    "GET",
    "/api/organizations/:tenantId/permissions",
    Tenant,
    Schema.Struct({ admin: Schema.Boolean, owner: Schema.Boolean }),
    signedIn((c, i) =>
      inControl(
        c.env,
        Organizations.use((s) => s.authorize(c.actor.userId, i.tenantId)),
        Organizations.Live,
      ).pipe(
        Effect.map((membership) => {
          const roles = membership.role.split(",");
          return {
            admin: roles.some((role) => role === "owner" || role === "admin"),
            owner: roles.includes("owner"),
          };
        }),
      ),
    ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
    },
  ),
};
