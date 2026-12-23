import { Billing } from "@domains/billing";
import type { DomainError } from "@tx-agent-kit/runtime";
import type { Effect } from "effect";
import { inControl, type ApplicationContext } from "../../platform/context";
import { billingLayer } from "../../platform/layers";
import { implement } from "../../platform/operation";
import * as contract from "./contract";

const billing = <A>(
  c: ApplicationContext,
  fn: (s: typeof Billing.Service) => Effect.Effect<A, DomainError>,
) => inControl(c.env, Billing.use(fn), billingLayer(c.env));

export const billingOperations = {
  getSubscription: implement(contract.getSubscription, (c, i) =>
    billing(c, (s) => s.subscriptionPublic(i.tenantId)),
  ),
  getBillingCapabilities: implement(contract.getBillingCapabilities, (c, i) =>
    billing(c, (s) => s.capabilities(i.tenantId)),
  ),
  checkout: implement(contract.checkout, (c, i) => billing(c, (s) => s.checkout(i.tenantId, "checkout"))),
  portal: implement(contract.portal, (c, i) => billing(c, (s) => s.checkout(i.tenantId, "portal"))),
  topup: implement(contract.topup, (c, i) => billing(c, (s) => s.checkout(i.tenantId, "topup"))),
  getRecharge: implement(contract.getRecharge, (c, i) => billing(c, (s) => s.recharge(i.tenantId))),
  updateRecharge: implement(contract.updateRecharge, (c, i) => billing(c, (s) => s.updateRecharge(i.tenantId, i))),
  getStripePublicKey: implement(contract.getStripePublicKey, (c) => billing(c, (s) => s.publicKey())),
  billingHistory: implement(contract.billingHistory, (c, i) => billing(c, (s) => s.history(i.tenantId))),
};
