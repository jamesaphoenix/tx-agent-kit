import { Schema } from "effect";
import {
  ApiId,
  READ,
  rootContract,
  rootQueryContract,
  signedInGroup,
} from "../../platform/contract";

export const CapabilitySchema = Schema.Struct({
  id: Schema.String,
  command: Schema.String,
  method: Schema.String,
  path: Schema.String,
  access: Schema.String,
  status: Schema.Literals(["allowed", "requires_context"]),
  effects: Schema.Struct({
    readOnly: Schema.Boolean,
    billable: Schema.Boolean,
    destructive: Schema.Boolean,
    idempotent: Schema.Boolean,
  }),
  surfaces: Schema.Array(Schema.Literals(["api", "sdk", "cli", "mcp"])),
});
export type CapabilityRecord = typeof CapabilitySchema.Type;

export const IdentitySchema = Schema.Struct({
  userId: ApiId,
  keyTenantId: Schema.optional(Schema.String),
  permissions: Schema.optional(Schema.Array(Schema.String)),
});

export const getCapabilities = rootQueryContract({
  id: "getCapabilities",
  group: "auth",
  command: "api capabilities",
  path: "/api/capabilities",
  access: "user",
  effects: READ,
  protocol: "capabilities",
  query: Schema.Struct({
    tenantId: Schema.optional(ApiId),
    workspaceId: Schema.optional(ApiId),
  }),
  output: Schema.Array(CapabilitySchema),
});

export const identity = rootContract("GET", {
  id: "identity",
  group: "auth",
  command: "auth identity",
  path: "/api/identity",
  access: "user",
  effects: READ,
  protocol: "identity",
  output: IdentitySchema,
});

export const authContracts = [getCapabilities, identity] as const;
export const authGroup = signedInGroup("auth", authContracts);
