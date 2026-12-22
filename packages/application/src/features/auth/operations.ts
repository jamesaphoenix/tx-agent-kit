import { Effect } from "effect";
import { discoverCapabilities } from "../../capabilities";
import { implement } from "../../operation";
import { signedIn } from "../../platform/access";
import * as contract from "./contract";

export const authOperations = {
  getCapabilities: implement(
    contract.getCapabilities,
    signedIn((c, i) =>
      discoverCapabilities(
        c.env,
        c.actor,
        {
          ...(i.tenantId !== undefined ? { tenantId: i.tenantId } : {}),
          ...(i.workspaceId !== undefined ? { workspaceId: i.workspaceId } : {}),
        },
        c.policyCatalog ?? [],
      ),
    ),
  ),
  identity: implement(
    contract.identity,
    signedIn((c) =>
      Effect.succeed({
        userId: c.actor.userId,
        ...(c.actor.keyTenantId ? { keyTenantId: c.actor.keyTenantId } : {}),
        ...(c.actor.permissions ? { permissions: c.actor.permissions } : {}),
      }),
    ),
  ),
};
