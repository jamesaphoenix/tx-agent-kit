import { AutomationListQuery, AutomationRunListQuery, Automations } from "@tx-agent-kit/automation";
import type { DomainError } from "@tx-agent-kit/runtime";
import type { Effect } from "effect";
import { inTenant, type ApplicationContext } from "../../platform/context";
import { implement } from "../../platform/operation";
import { listItems } from "../../platform/list";
import * as contract from "./contract";

const automations = <A>(
  c: ApplicationContext,
  i: { readonly tenantId: string },
  fn: (s: typeof Automations.Service) => Effect.Effect<A, DomainError>,
) => inTenant(c.env, i.tenantId, Automations.use(fn), Automations.Live);

export const automationsOperations = {
  listAutomations: implement(contract.listAutomations, (c, i) =>
    automations(c, i, (s) => listItems(i, AutomationListQuery, s.listPage)),
  ),
  createAutomation: implement(contract.createAutomation, (c, i) => automations(c, i, (s) => s.create(i))),
  pauseAutomation: implement(contract.pauseAutomation, (c, i) => automations(c, i, (s) => s.pause(i.id, i.enabled))),
  automationHistory: implement(contract.automationHistory, (c, i) =>
    automations(c, i, (s) =>
      listItems(i, AutomationRunListQuery, (query) => s.historyPage(i.id, query)),
    ),
  ),
};
