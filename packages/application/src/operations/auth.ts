import { Effect, Schema } from "effect";
import { Capability, discoverCapabilities } from "../capabilities";
import { op } from "../operation";
import { actor, Empty, ID } from "./shared";
export const authOperations = [
  op(
    "getCapabilities",
    "api capabilities",
    "GET",
    "/api/capabilities",
    Schema.Struct({
      tenantId: Schema.optional(ID),
      workspaceId: Schema.optional(ID),
    }),
    Schema.Array(Capability),
    (c, i) =>
      discoverCapabilities(
        c.env,
        actor(c),
        {
          ...(i.tenantId !== undefined ? { tenantId: i.tenantId } : {}),
          ...(i.workspaceId !== undefined ? { workspaceId: i.workspaceId } : {}),
        },
        c.policyCatalog ?? [],
      ),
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
  op(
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
    (c) =>
      Effect.succeed({
        userId: actor(c).userId,
        ...(actor(c).keyTenantId ? { keyTenantId: actor(c).keyTenantId } : {}),
        ...(actor(c).permissions ? { permissions: actor(c).permissions } : {}),
      }),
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
];
