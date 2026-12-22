import { Layer } from "effect";
import { AdminLayer } from "@/features/admin/queries";
import { ApiKeysLayer } from "@/features/api-keys/queries";
import { AuditLayer } from "@/features/audit/queries";
import { AuthLayer } from "@/features/auth/queries";
import { AutomationLayer } from "@/features/automation/queries";
import { BillingLayer } from "@/features/billing/queries";
import { CampaignsLayer } from "@/features/campaigns/queries";
import { CreditsLayer } from "@/features/credits/queries";
import { EmailLayer } from "@/features/email/queries";
import { FeatureBoardLayer } from "@/features/feature-board/queries";
import { FeedbackLayer } from "@/features/feedback/queries";
import { NativeJobsLayer } from "@/features/native-jobs/queries";
import { NotificationsLayer } from "@/features/notifications/queries";
import { OrganizationLayer } from "@/features/organization/queries";

/** Every feature's queries and commands. */
export const AppServicesLayer = Layer.mergeAll(
  AdminLayer,
  ApiKeysLayer,
  AuditLayer,
  AuthLayer,
  AutomationLayer,
  BillingLayer,
  CampaignsLayer,
  CreditsLayer,
  EmailLayer,
  FeatureBoardLayer,
  FeedbackLayer,
  NativeJobsLayer,
  NotificationsLayer,
  OrganizationLayer,
);
