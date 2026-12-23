// Test-only row builders backed by @tx-agent-kit/testing.
import { makeTableFactory } from "@tx-agent-kit/testing";
import { campaigns, emailPreferences, emailSends } from "./schema";
import { enrollments } from "./schema.internal";

export const emailSendsFactory = makeTableFactory(emailSends, {
  required: ["tenantId"],
});

export const emailPreferencesFactory = makeTableFactory(emailPreferences, {
  required: ["tenantId"],
  defaults: ({ unique }) => ({
    recipient: `recipient-${unique}@example.test`,
    token: crypto.randomUUID(),
  }),
});

export const campaignsFactory = makeTableFactory(campaigns, {
  required: ["tenantId"],
  defaults: () => ({ steps: [] }),
});

export const enrollmentsFactory = makeTableFactory(enrollments, {
  required: ["tenantId", "campaignId"],
});

export const createEmailSendsFactory = emailSendsFactory.buildInsert;
export const createEmailPreferencesFactory =
  emailPreferencesFactory.buildInsert;
export const createCampaignsFactory = campaignsFactory.buildInsert;
export const createEnrollmentsFactory = enrollmentsFactory.buildInsert;

export const testFactories = {
  email_sends: createEmailSendsFactory,
  email_preferences: createEmailPreferencesFactory,
  email_campaigns: createCampaignsFactory,
  email_enrollments: createEnrollmentsFactory,
};
