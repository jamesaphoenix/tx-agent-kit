import { Automations } from "@domains/automation";
import { Billing, canStillBill } from "@domains/billing";
import { Campaigns } from "@domains/email";
import { Organizations } from "@domains/organization";
import { failure } from "@tx-agent-kit/runtime";
import { Effect, Layer } from "effect";
import { callAuth } from "../platform/auth-call";
import {
  inControl,
  inTenant,
  placeTenant,
  type SignedInContext,
} from "../platform/context";
import { billingLayer } from "../platform/layers";

/** Delete an organization for its owner, refusing while a subscription still bills for it. */
export const deleteOrganization = (c: SignedInContext, tenantId: string) =>
  Effect.gen(function* () {
    const { membership, subscription } = yield* inControl(
      c.env,
      Effect.gen(function* () {
        const organizations = yield* Organizations;
        const billing = yield* Billing;
        const membership = yield* organizations.authorize(c.actor.userId, tenantId);
        const [subscription] = yield* billing.subscription(tenantId);
        return { membership, subscription };
      }),
      Layer.mergeAll(Organizations.Live, billingLayer(c.env)),
    );
    if (!membership.role.split(",").includes("owner"))
      return yield* failure("forbidden", "Only an owner can delete an organization.");
    if (canStillBill(subscription))
      return yield* failure(
        "conflict",
        "Cancel the subscription before deleting the organization.",
      );
    // Nobody can turn these off once the organization is gone, so they go first. If a step
    // fails, the organization is still there and its owner can delete it again.
    yield* inControl(
      c.env,
      Billing.use((s) => s.disableRecharge(tenantId)),
      billingLayer(c.env),
    );
    // An organization whose creation stopped halfway has no tenant database yet.
    yield* placeTenant(c.env, tenantId, c.env.DEFAULT_SHARD);
    yield* inTenant(
      c.env,
      tenantId,
      Effect.gen(function* () {
        const automations = yield* Automations;
        const campaigns = yield* Campaigns;
        yield* automations.pauseAll();
        yield* campaigns.cancelAll();
      }),
      Layer.mergeAll(Automations.Live, Campaigns.Live),
    );
    yield* callAuth(() =>
      c.auth.api.deleteOrganization({
        headers: c.actor.headers,
        body: { organizationId: tenantId },
      }),
    );
    return { ok: true };
  });
