import { CreditLedgerListQuery, Credits, UsageRecordListQuery } from "@domains/credits";
import type { DomainError } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { inTenant, type ApplicationContext } from "../../platform/context";
import { implement } from "../../platform/operation";
import { listItems } from "../../platform/list";
import { settleReservation } from "../../workflows/settle-credits";
import * as contract from "./contract";

const credit = <A>(
  c: ApplicationContext,
  i: { readonly tenantId: string },
  fn: (s: typeof Credits.Service) => Effect.Effect<A, DomainError>,
) => inTenant(c.env, i.tenantId, Credits.use(fn), Credits.Live);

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
