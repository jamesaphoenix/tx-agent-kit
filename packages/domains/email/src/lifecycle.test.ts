import { expect, it } from "vitest";
import {
  findLifecycleCampaign,
  hasImmediateLifecycleEmail,
  lifecycleCampaignId,
  lifecycleCampaigns,
} from "./lifecycle";

it("keeps every lifecycle campaign reachable, sendable and free of self-cancelling triggers", () => {
  const slugs = lifecycleCampaigns.map((campaign) => campaign.slug);
  expect(new Set(slugs).size).toBe(slugs.length);
  for (const campaign of lifecycleCampaigns) {
    expect(campaign.steps.length).toBeGreaterThan(0);
    expect(campaign.steps.every((step) => step.delayMs >= 0)).toBe(true);
    expect(campaign.cancelOn).not.toContain(campaign.trigger);
    expect(findLifecycleCampaign(lifecycleCampaignId(campaign.slug))).toBe(
      campaign,
    );
  }
});

it("resolves nothing for tenant campaigns or retired slugs", () => {
  expect(findLifecycleCampaign(crypto.randomUUID())).toBeUndefined();
  expect(findLifecycleCampaign(lifecycleCampaignId("retired"))).toBeUndefined();
});

it("only treats zero-delay first steps as immediate", () => {
  expect(hasImmediateLifecycleEmail("organization.created")).toBe(true);
  expect(hasImmediateLifecycleEmail("billing.subscription_cancelled")).toBe(
    false,
  );
});
