import { Organizations } from "@tx-agent-kit/organization";
import { inControl } from "../../platform/context";
import {
  getPrivateFeedbackRankings,
  getPrivateFeedbackSummary,
  listPrivateFeedbackItems,
  updatePrivateFeedbackTriage,
} from "../../workflows/feedback-hub";
import { implement } from "../../platform/operation";
import { systemAdminOnly } from "../../platform/access";
import * as contract from "./contract";

export const adminOperations = {
  adminOrganizations: implement(
    contract.adminOrganizations,
    systemAdminOnly((c) =>
      inControl(
        c.env,
        Organizations.use((s) => s.listAllOrganizations(100)),
        Organizations.Live,
      ),
    ),
  ),
  getAdminFeedbackSummary: implement(
    contract.getAdminFeedbackSummary,
    systemAdminOnly((c, i) => getPrivateFeedbackSummary(c.env, i)),
  ),
  listAdminFeedbackItems: implement(
    contract.listAdminFeedbackItems,
    systemAdminOnly((c, i) => listPrivateFeedbackItems(c.env, i)),
  ),
  getAdminFeedbackRankings: implement(
    contract.getAdminFeedbackRankings,
    systemAdminOnly((c, i) => getPrivateFeedbackRankings(c.env, i)),
  ),
  updateAdminFeedbackTriage: implement(
    contract.updateAdminFeedbackTriage,
    systemAdminOnly((c, { source, id, ...patch }) =>
      updatePrivateFeedbackTriage(c.env, { source, id, patch, updatedBy: c.actor.userId }),
    ),
  ),
};
