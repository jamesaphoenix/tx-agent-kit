import { Campaign, CampaignListQuery, Campaigns } from "@tx-agent-kit/email";
import { Effect, Schema } from "effect";
import { inTenant } from "../context";
import { op } from "../operation";
import { ID, Name, Ok, Resource, TenantList, toListQueryInput } from "./shared";
export const campaignsOperations = {
  listCampaigns: op(
    "listCampaigns",
    "campaigns list",
    "GET",
    "/api/organizations/:tenantId/campaigns",
    TenantList,
    Schema.Array(Campaign),
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Campaigns.use((s) =>
          toListQueryInput(i, CampaignListQuery).pipe(
            Effect.flatMap((query) => s.listPage(query)),
            Effect.map((page) => [...page.items]),
          ),
        ),
        Campaigns.Live,
      ),
    {
      effects: {
        readOnly: true,
        billable: false,
        destructive: false,
        idempotent: true,
      },
      admin: true,
      module: "campaigns",
    },
  ),
  createCampaign: op(
    "createCampaign",
    "campaigns create",
    "POST",
    "/api/organizations/:tenantId/campaigns",
    Schema.Struct({
      tenantId: ID,
      name: Name,
      trigger: Name,
      steps: Schema.Array(
        Schema.Struct({
          delayMs: Schema.Finite.pipe(
            Schema.check(Schema.isInt()),
            Schema.check(Schema.isGreaterThanOrEqualTo(0)),
          ),
          subject: Name,
          body: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
        }),
      ).pipe(
        Schema.check(Schema.isMinLength(1)),
        Schema.check(Schema.isMaxLength(20)),
      ),
    }),
    Campaign,
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Campaigns.use((s) => s.create(i)),
        Campaigns.Live,
      ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
      module: "campaigns",
    },
  ),
  enrollCampaign: op(
    "enrollCampaign",
    "campaigns enroll",
    "POST",
    "/api/organizations/:tenantId/campaigns/:id/enroll",
    Schema.Struct({
      tenantId: ID,
      id: ID,
      email: Schema.String.pipe(
        Schema.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)),
      ),
    }),
    Ok,
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Campaigns.use((s) => s.enroll(i.id, i.email)),
        Campaigns.Live,
      ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
      module: "campaigns",
    },
  ),
  cancelCampaign: op(
    "cancelCampaign",
    "campaigns cancel",
    "POST",
    "/api/organizations/:tenantId/campaigns/:id/cancel",
    Resource,
    Ok,
    (c, i) =>
      inTenant(
        c.env,
        i.tenantId,
        Campaigns.use((s) => s.cancel(i.id)),
        Campaigns.Live,
      ),
    {
      effects: {
        readOnly: false,
        billable: false,
        destructive: false,
        idempotent: false,
      },
      admin: true,
      module: "campaigns",
    },
  ),
};
