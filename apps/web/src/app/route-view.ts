import { Schema } from "effect";
import { Html } from "effect/ui/html";
import { CreditsPage } from "@/features/credits/credits-page";
import { DashboardPage } from "@/features/dashboard/dashboard-page";
import { EmailPage } from "@/features/email/email-page";
import { FeaturesPage } from "@/features/feature-board/feature-board-page";
import { FeedbackPage } from "@/features/feedback/feedback-page";
import { NotificationsPage } from "@/features/notifications/notifications-page";
import { AppRoute } from "@/lib/routes";
import {
  LazyBillingPage,
  LazyCampaignsPage,
  LazyAutomationsPage,
  LazyNativeJobsPage,
  LazyAuditPage,
  LazyDataPage,
  LazyAdminPage,
  LazyAdminFeedbackPage,
  lazyFallback,
} from "./lazy-pages";
import { SettingsRouteView } from "./settings-view";

export const WorkbenchRouteView = Html.component({
  name: "WorkbenchRouteView",
  props: Schema.Struct({
    route: AppRoute,
    tenantId: Schema.String,
    workspaceName: Schema.String,
    admin: Schema.Boolean,
    owner: Schema.Boolean,
    systemAdmin: Schema.Boolean,
    userId: Schema.String,
    userName: Schema.String,
    userEmail: Schema.String,
    sessionId: Schema.String,
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) => {
    const { route, tenantId, admin } = h.props;
    switch (route._tag) {
      case "Dashboard":
        return DashboardPage(h, {
          props: {
            tenantId,
            workspaceName: h.props.workspaceName,
            admin,
          },
        });
      case "Features":
        return FeaturesPage(h, {
          props: {
            tenantId,
            admin,
            pageSize: route.search.limit,
          },
        });
      case "FeedbackAdmin":
        return FeedbackPage(h, {
          props: { roadmap: false, embedded: true },
        });
      case "Credits":
        return CreditsPage(h, {
          props: {
            tenantId,
            admin,
            pageSize: route.search.limit,
          },
        });
      case "Billing":
        return LazyBillingPage(h, {
          props: { tenantId, admin, paid: route.search.checkout === "success" },
          fallback: (result) => lazyFallback(h, result),
        });
      case "Notifications":
        return NotificationsPage(h, {
          props: { tenantId },
        });
      case "Email":
        return EmailPage(h, {
          props: { tenantId, admin },
        });
      case "Campaigns":
        return LazyCampaignsPage(h, {
          props: { tenantId, admin },
          fallback: (result) => lazyFallback(h, result),
        });
      case "Automations":
        return LazyAutomationsPage(h, {
          props: { tenantId, admin },
          fallback: (result) => lazyFallback(h, result),
        });
      case "NativeJobs":
        return LazyNativeJobsPage(h, {
          props: {
            tenantId,
            admin,
            initialJobId: route.search.jobId,
          },
          fallback: (result) => lazyFallback(h, result),
        });
      case "Audit":
        return LazyAuditPage(h, {
          props: {
            tenantId,
            admin,
            pageSize: route.search.limit,
          },
          fallback: (result) => lazyFallback(h, result),
        });
      case "Data":
        return LazyDataPage(h, {
          props: {
            tenantId,
            group: route.search.group,
            query: route.search.q,
          },
          fallback: (result) => lazyFallback(h, result),
        });
      case "Admin":
        return LazyAdminPage(h, {
          props: {},
          fallback: (result) => lazyFallback(h, result),
        });
      case "AdminFeedback":
        return LazyAdminFeedbackPage(h, {
          props: {
            systemAdmin: h.props.systemAdmin,
            initialSource: route.search.source,
            initialStatus: route.search.status,
            initialSentiment: route.search.sentiment,
            initialSince: route.search.since,
            initialQuery: route.search.q,
          },
          fallback: (result) => lazyFallback(h, result),
        });
      case "Settings":
      case "SettingsProfile":
      case "SettingsOrganization":
      case "SettingsMembers":
      case "SettingsWorkspaces":
      case "SettingsApiKeys":
      case "SettingsSecurity":
      case "SettingsBilling":
      case "SettingsCli":
      case "SettingsMcp":
        return SettingsRouteView(h, {
          props: {
            route,
            tenantId,
            admin,
            owner: h.props.owner,
            userId: h.props.userId,
            userName: h.props.userName,
            userEmail: h.props.userEmail,
            sessionId: h.props.sessionId,
          },
        });
      default:
        return DashboardPage(h, {
          props: {
            tenantId,
            workspaceName: h.props.workspaceName,
            admin,
          },
        });
    }
  },
});
