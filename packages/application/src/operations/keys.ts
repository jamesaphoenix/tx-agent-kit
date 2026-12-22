import { AuthDirectory } from "@tx-agent-kit/auth";
import { ApiKeyPublicSchema } from "@tx-agent-kit/auth/api";
import { attempt, failure } from "@tx-agent-kit/runtime";
import { Effect, Schema } from "effect";
import { inControl } from "../context";
import { canDelegate, normalizeGrants } from "../policy";
import { op } from "../operation";
import { ID, Name, Ok, Resource, signedIn, Tenant } from "./shared";

export const keysOperations = {
  listApiKeys: op(
    "listApiKeys",
    "keys list",
    "GET",
    "/api/organizations/:tenantId/api-keys",
    Tenant,
    Schema.Array(ApiKeyPublicSchema),
    (c, i) =>
      inControl(
        c.env,
        AuthDirectory.use((s) => s.listApiKeys(i.tenantId)),
        AuthDirectory.Live,
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      admin: true,
    },
  ),
  createApiKey: op(
    "createApiKey",
    "keys create",
    "POST",
    "/api/organizations/:tenantId/api-keys",
    Schema.Struct({
      tenantId: ID,
      name: Name,
      expiresIn: Schema.Finite.pipe(
        Schema.check(Schema.isInt()),
        Schema.check(Schema.isGreaterThanOrEqualTo(86400)),
        Schema.check(Schema.isLessThanOrEqualTo(31536000)),
      ).pipe(Schema.withDecodingDefaultType(Effect.succeed(2592000))),
      operations: Schema.Array(ID).pipe(Schema.check(Schema.isMinLength(1))),
    }),
    Schema.Struct({ id: ID, key: ID }),
    signedIn((c, i) =>
      Effect.gen(function* () {
        const eligible = (c.policyCatalog ?? []).filter(
          (operation) =>
            operation.path.includes(":tenantId") && !operation.protocol,
        );
        const grants = normalizeGrants(i.operations, eligible);
        if (
          grants.length !== new Set(i.operations).size ||
          (c.actor.credential &&
            !canDelegate(c.actor.permissions ?? [], grants, eligible))
        )
          return yield* failure(
              "invalid",
              "Unknown permissions or delegation exceeds this credential.",
            );
        const key = yield* attempt(() =>
          c.auth.api.createApiKey({
            body: {
              configId: "organization",
              organizationId: i.tenantId,
              userId: c.actor.userId,
              name: i.name,
              expiresIn: i.expiresIn,
              permissions: { api: grants },
              metadata: { createdBy: c.actor.userId },
            },
          }),
        );
        return { id: key.id, key: key.key };
      })),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
    },
  ),
  revokeApiKey: op(
    "revokeApiKey",
    "keys revoke",
    "DELETE",
    "/api/organizations/:tenantId/api-keys/:id",
    Resource,
    Ok,
    signedIn((c, i) =>
      Effect.gen(function* () {
        const key = yield* inControl(
          c.env,
          AuthDirectory.use((s) => s.findApiKey(i.tenantId, i.id)),
          AuthDirectory.Live,
        );
        if (!key)
          return yield* failure("not_found", "API key not found.");
        yield* attempt(() =>
          c.auth.api.deleteApiKey({
            headers: c.actor.headers,
            body: { configId: "organization", keyId: i.id },
          }),
        );
        return { ok: true };
      })),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: true,
        idempotent: true,
      },
      admin: true,
    },
  ),
};
