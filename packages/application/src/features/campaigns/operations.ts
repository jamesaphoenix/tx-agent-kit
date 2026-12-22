import { CampaignListQuery, Campaigns } from "@tx-agent-kit/email";
import type { DomainError } from "@tx-agent-kit/runtime";
import type { Effect } from "effect";
import { inTenant, type ApplicationContext } from "../../platform/context";
import { implement } from "../../platform/operation";
import { listItems } from "../../platform/list";
import * as contract from "./contract";

const campaigns = <A>(
  c: ApplicationContext,
  i: { readonly tenantId: string },
  fn: (s: typeof Campaigns.Service) => Effect.Effect<A, DomainError>,
) => inTenant(c.env, i.tenantId, Campaigns.use(fn), Campaigns.Live);

export const campaignsOperations = {
  listCampaigns: implement(contract.listCampaigns, (c, i) =>
    campaigns(c, i, (s) => listItems(i, CampaignListQuery, s.listPage)),
  ),
  createCampaign: implement(contract.createCampaign, (c, i) => campaigns(c, i, (s) => s.create(i))),
  enrollCampaign: implement(contract.enrollCampaign, (c, i) => campaigns(c, i, (s) => s.enroll(i.id, i.email))),
  cancelCampaign: implement(contract.cancelCampaign, (c, i) => campaigns(c, i, (s) => s.cancel(i.id))),
};
