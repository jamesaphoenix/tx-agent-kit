import { ApiKeyPublicSchema } from "@tx-agent-kit/auth/api";
import { Effect, Schema } from "effect";
import {
  ApiId,
  ApiName,
  ApiOkSchema,
  bodyContract,
  contract,
  DELETE,
  READ,
  resourceParams,
  signedInGroup,
  tenantParams,
  WRITE,
} from "../../platform/contract";

export const listApiKeys = contract("GET", {
  id: "listApiKeys",
  group: "keys",
  command: "keys list",
  path: "/api/organizations/:tenantId/api-keys",
  access: "admin",
  effects: READ,
  params: tenantParams,
  output: Schema.Array(ApiKeyPublicSchema),
});

export const createApiKey = bodyContract("POST", {
  id: "createApiKey",
  group: "keys",
  command: "keys create",
  path: "/api/organizations/:tenantId/api-keys",
  access: "admin",
  effects: WRITE,
  params: tenantParams,
  body: Schema.Struct({
    name: ApiName,
    expiresIn: Schema.Finite.pipe(
      Schema.check(Schema.isInt()),
      Schema.check(Schema.isGreaterThanOrEqualTo(86400)),
      Schema.check(Schema.isLessThanOrEqualTo(31536000)),
    ).pipe(Schema.withDecodingDefaultType(Effect.succeed(2592000))),
    operations: Schema.Array(ApiId).pipe(Schema.check(Schema.isMinLength(1))),
  }),
  output: Schema.Struct({ id: ApiId, key: ApiId }),
});

export const revokeApiKey = contract("DELETE", {
  id: "revokeApiKey",
  group: "keys",
  command: "keys revoke",
  path: "/api/organizations/:tenantId/api-keys/:id",
  access: "admin",
  effects: DELETE,
  params: resourceParams,
  output: ApiOkSchema,
});

export const keysContracts = [listApiKeys, createApiKey, revokeApiKey] as const;
export const keysGroup = signedInGroup("keys", keysContracts);
