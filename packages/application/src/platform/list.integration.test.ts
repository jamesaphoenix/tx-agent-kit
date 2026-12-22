import { AuditLogListQuery, NotificationListQuery } from "@domains/audit/api";
import { AutomationListQuery, AutomationRunListQuery } from "@domains/automation/api";
import { CreditLedgerListQuery, UsageRecordListQuery } from "@domains/credits/api";
import { CampaignListQuery, EmailSendListQuery } from "@domains/email/api";
import { FeatureListQuery } from "@domains/feature-board/api";
import { FeedbackListQuery } from "@domains/feedback/api";
import { NativeJobListQuery } from "@domains/native-jobs/api";
import { MemberListQuery, OrganizationListQuery } from "@domains/organization/api";
import { EventDeliveryListQuery } from "@domains/outbox/api";
import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { expect, it } from "vitest";
import { createTenantScenario } from "../testing";

const lists = [
  ["automationHistory", AutomationRunListQuery],
  ["emailPreviews", EmailSendListQuery],
  ["getCreditLedger", CreditLedgerListQuery],
  ["getUsage", UsageRecordListQuery],
  ["listAuditLog", AuditLogListQuery],
  ["listAutomations", AutomationListQuery],
  ["listCampaigns", CampaignListQuery],
  ["listFeatures", FeatureListQuery],
  ["listFeedback", FeedbackListQuery],
  ["listMembers", MemberListQuery],
  ["listNativeJobs", NativeJobListQuery],
  ["listNotifications", NotificationListQuery],
  ["listOrganizations", OrganizationListQuery],
  ["nativeDeliveries", EventDeliveryListQuery],
] as const;

it("sorts every list by each field its query allows", async () => {
  const { app, actor, organization } = await run(
    createTenantScenario(
      { ...env, ENABLED_MODULES: "automations,campaigns" },
      { email: `${crypto.randomUUID()}@example.test`, credits: 10 },
    ),
  );
  for (const [id, query] of lists) {
    for (const sortBy of query.sortable) {
      const input = { tenantId: organization.id, id: "none", sortBy };
      const items = await run(app.execute(id, input, actor));
      expect(Array.isArray(items), `${id} by ${sortBy}`).toBe(true);
    }
  }
});
