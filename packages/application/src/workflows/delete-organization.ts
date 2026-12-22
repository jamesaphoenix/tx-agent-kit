import { Billing } from "@tx-agent-kit/billing";
import { Organizations } from "@tx-agent-kit/organization";
import { attempt, failure } from "@tx-agent-kit/runtime";
import { Effect, Layer } from "effect";
import { inControl, type SignedInContext } from "../platform/context";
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
    if (subscription?.stripeSubscriptionId && subscription.status !== "canceled")
      return yield* failure(
        "conflict",
        "Cancel the subscription before deleting the organization.",
      );
    yield* attempt(() =>
      c.auth.api.deleteOrganization({
        headers: c.actor.headers,
        body: { organizationId: tenantId },
      }),
    );
    return { ok: true };
  });
