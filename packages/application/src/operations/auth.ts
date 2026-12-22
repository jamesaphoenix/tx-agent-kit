import { Effect, Schema } from "effect";
import { Capability, discoverCapabilities } from "../capabilities";
import { op } from "../operation";
import { Empty, ID, signedIn } from "./shared";
export const authOperations = {
  getCapabilities: op(
    "getCapabilities",
    "api capabilities",
    "GET",
    "/api/capabilities",
    Schema.Struct({
      tenantId: Schema.optional(ID),
      workspaceId: Schema.optional(ID),
    }),
    Schema.Array(Capability),
    signedIn((c, i) =>
      discoverCapabilities(
        c.env,
        c.actor,
        {
          ...(i.tenantId !== undefined ? { tenantId: i.tenantId } : {}),
          ...(i.workspaceId !== undefined ? { workspaceId: i.workspaceId } : {}),
        },
        c.policyCatalog ?? [],
      )),
    {
      group: "auth",
      protocol: "capabilities",
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
    },
  ),
  identity: op(
    "identity",
    "auth identity",
    "GET",
    "/api/identity",
    Empty,
    Schema.Struct({
      userId: ID,
      keyTenantId: Schema.optional(Schema.String),
      permissions: Schema.optional(Schema.Array(Schema.String)),
    }),
    signedIn((c) =>
      Effect.succeed({
        userId: c.actor.userId,
        ...(c.actor.keyTenantId ? { keyTenantId: c.actor.keyTenantId } : {}),
        ...(c.actor.permissions ? { permissions: c.actor.permissions } : {}),
      })),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      protocol: "identity",
    },
  ),
};
