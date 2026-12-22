import { Billing } from "@tx-agent-kit/billing";
import { CreditLedgerListQuery, Credits, UsageRecordListQuery } from "@tx-agent-kit/credits";
import type { DomainError } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { inControl, inTenant, type ApplicationContext } from "../../platform/context";
import { billingLayer } from "../../platform/layers";
import { implement } from "../../platform/operation";
import { listItems } from "../../platform/list";
import { settleReservation } from "../../workflows/settle-credits";
import * as contract from "./contract";

const billing = <A>(
  c: ApplicationContext,
  fn: (s: typeof Billing.Service) => Effect.Effect<A, DomainError>,
) => inControl(c.env, Billing.use(fn), billingLayer(c.env));

const credit = <A>(
  c: ApplicationContext,
  i: { readonly tenantId: string },
  fn: (s: typeof Credits.Service) => Effect.Effect<A, DomainError>,
) => inTenant(c.env, i.tenantId, Credits.use(fn), Credits.Live);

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

export const creditsOperations = {
  getCreditAccount: implement(contract.getCreditAccount, (c, i) => credit(c, i, (s) => s.account())),
  getCreditLedger: implement(contract.getCreditLedger, (c, i) =>
    credit(c, i, (s) => listItems(i, CreditLedgerListQuery, s.ledgerPage)),
  ),
  getUsage: implement(contract.getUsage, (c, i) =>
    credit(c, i, (s) => listItems(i, UsageRecordListQuery, s.usagePage)),
  ),
  reserveCredits: implement(contract.reserveCredits, (c, i) =>
    credit(c, i, (s) => s.reserve(i.id, i.amount, i.operation)),
  ),
  commitCredits: implement(contract.commitCredits, (c, i) =>
    settleReservation(c, i, (s) => s.commit(i.id, i.amount)),
  ),
  releaseCredits: implement(contract.releaseCredits, (c, i) => settleReservation(c, i, (s) => s.release(i.id))),
  setSpendCap: implement(contract.setSpendCap, (c, i) =>
    credit(c, i, (s) => s.setSpendCap(i.amount).pipe(Effect.andThen(s.account()))),
  ),
};
