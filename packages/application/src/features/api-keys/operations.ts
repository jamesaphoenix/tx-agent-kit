import { AuthDirectory } from "@domains/auth";
import { failure, type DomainError } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { callAuth } from "../../platform/auth-call";
import { inControl, type ApplicationContext } from "../../platform/context";
import { implement } from "../../platform/operation";
import { signedIn } from "../../platform/access";
import { canDelegate, isGrant } from "../../platform/policy";
import * as contract from "./contract";

const directory = <A>(
  c: ApplicationContext,
  fn: (s: typeof AuthDirectory.Service) => Effect.Effect<A, DomainError>,
) => inControl(c.env, AuthDirectory.use(fn), AuthDirectory.Live);

export const keysOperations = {
  listApiKeys: implement(contract.listApiKeys, (c, i) => directory(c, (s) => s.listApiKeys(i.tenantId))),
  createApiKey: implement(
    contract.createApiKey,
    signedIn((c, i) =>
      Effect.gen(function* () {
        const eligible = c.policyCatalog.filter(
          (operation) => operation.path.includes(":tenantId") && !operation.protocol,
        );
        const grants = [...new Set(i.operations)];
        const unknown = grants.find((grant) => !isGrant(grant, eligible));
        if (unknown !== undefined)
          return yield* failure(
            "invalid",
            `Unknown permission "${unknown}". Use api:read, api:write, or op: and the name of an operation.`,
          );
        if (c.actor.credential && !canDelegate(c.actor.permissions ?? [], grants, eligible))
          return yield* failure(
            "forbidden",
            "A key cannot create a key that may do more than itself.",
          );
        const key = yield* callAuth(() =>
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
      }),
    ),
  ),
  revokeApiKey: implement(
    contract.revokeApiKey,
    signedIn((c, i) =>
      Effect.gen(function* () {
        const key = yield* directory(c, (s) => s.findApiKey(i.tenantId, i.id));
        if (!key) return yield* failure("not_found", "API key not found.");
        yield* callAuth(() =>
          c.auth.api.deleteApiKey({
            headers: c.actor.headers,
            body: { configId: "organization", keyId: i.id },
          }),
        );
        return { ok: true };
      }),
    ),
  ),
};
