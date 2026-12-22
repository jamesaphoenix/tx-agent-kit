import { project } from "@tx-agent-kit/config";
import { Cause, Effect, Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  Command,
  Component,
  Head,
  Router,
  Subscription,
  UiSchema,
  type View,
} from "effect/ui";
import { Html, HtmlHead } from "effect/ui/html";
import { PageShell } from "@/components/app/page-shell";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Toaster, ToastProvider } from "@/components/ui/sonner";
import { setActiveTenantId } from "@/lib/edge-client";
import { formatErrorMessage } from "@/lib/errors";
import { Icon } from "@/lib/icon";
import { AlertCircleIcon, RefreshCcwIcon } from "@/lib/icons";
import { getNavItems, navItemToRoute } from "@/lib/nav-registry";
import {
  captureProductPageview,
  syncProductAnalyticsIdentity,
} from "@/lib/product-analytics";
import { syncWebSentryUser } from "@/lib/sentry";
import { AuthPage, PasswordRecoveryPage } from "@/pages/auth";
import { CreditsPage } from "@/pages/credits";
import { DashboardPage } from "@/pages/dashboard";
import { EmailPage } from "@/pages/email";
import { EmailFeedbackPage } from "@/pages/email-feedback";
import { FeaturesPage } from "@/pages/features";
import { FeedbackPage } from "@/pages/feedback";
import {
  BlogArticlePage,
  BlogPage,
  ChangelogPage,
  LandingPage,
  LegalPage,
  NotFoundPage,
  PricingPage,
} from "@/pages/landing";
import { NotificationsPage } from "@/pages/notifications";
import {
  DevicePage,
  InvitePage,
  OAuthConsentPage,
  OnboardingPage,
  UnsubscribePage,
} from "@/pages/public-flows";
import { SettingsApiKeysPage, SettingsCliMcpPage } from "@/pages/settings/api-keys";
import { SettingsLayout } from "@/pages/settings/layout";
import { SettingsMembersPage } from "@/pages/settings/members";
import { SettingsOrganizationPage } from "@/pages/settings/organization";
import { SettingsProfilePage } from "@/pages/settings/profile";
import { SettingsSecurityPage } from "@/pages/settings/security";
import { SettingsWorkspacesPage } from "@/pages/settings/workspaces";
import {
  CapabilitiesQuery,
  ModulesQuery,
  OrganizationsQuery,
  PermissionsQuery,
  SessionQuery,
  SetActiveOrganizationCommand,
  SignOutCommand,
  WorkspacesQuery,
} from "@/queries";
import {
  AppNavigation,
  AppRoute,
  isPublicRoute,
  type AppRouteValue,
} from "@/routes";

// Lazy-loaded secondary and operational module pages to keep initial bundle lean.
const LazyBillingPage = Component.lazy("BillingPage", () =>
  import("@/pages/billing").then((m) => m.BillingPage),
);
const LazyCampaignsPage = Component.lazy("CampaignsPage", () =>
  import("@/pages/campaigns").then((m) => m.CampaignsPage),
);
const LazyAutomationsPage = Component.lazy("AutomationsPage", () =>
  import("@/pages/automations").then((m) => m.AutomationsPage),
);
const LazyNativeJobsPage = Component.lazy("NativeJobsPage", () =>
  import("@/pages/native-jobs").then((m) => m.NativeJobsPage),
);
const LazyAuditPage = Component.lazy("AuditPage", () =>
  import("@/pages/audit").then((m) => m.AuditPage),
);
const LazyDataPage = Component.lazy("DataPage", () =>
  import("@/pages/data").then((m) => m.DataPage),
);
const LazyAdminPage = Component.lazy("AdminPage", () =>
  import("@/pages/admin").then((m) => m.AdminPage),
);
const LazyAdminFeedbackPage = Component.lazy("AdminFeedbackPage", () =>
  import("@/pages/admin-feedback").then((m) => m.AdminFeedbackPage),
);

function lazyFallback<Msg>(
  h: Html.H<Msg>,
  result: Component.Lazy.Result,
): View.Content<Msg> {
  if (result._tag === "Failure") {
    return h.div.class("p-6").children(
      Alert(h, { variant: "destructive" }).children(
        Icon(h, AlertCircleIcon),
        AlertTitle(h).children("Unable to load module"),
        AlertDescription(h).children(
          "Reload the page or choose another section from the sidebar.",
        ),
      ),
    );
  }
  return h.div.class("space-y-4 px-5 py-6 md:px-7").children(
    Skeleton(h, { class: "h-8 w-56" }),
    Skeleton(h, { class: "h-32 w-full rounded-xl" }),
    Skeleton(h, { class: "h-48 w-full rounded-xl" }),
  );
}

function routePathForReturnTo(route: AppRouteValue): string {
  switch (route._tag) {
    case "Dashboard":
      return "/dashboard";
    case "Features":
      return "/features";
    case "FeedbackAdmin":
      return "/feedback-admin";
    case "Credits":
      return "/credits";
    case "Billing":
      return "/billing";
    case "Notifications":
      return "/notifications";
    case "Email":
      return "/email";
    case "Campaigns":
      return "/campaigns";
    case "Automations":
      return "/automations";
    case "NativeJobs":
      return "/native-jobs";
    case "Audit":
      return "/audit";
    case "Data":
      return "/data";
    case "Settings":
      return "/settings";
    case "SettingsProfile":
      return "/settings/profile";
    case "SettingsOrganization":
      return "/settings/organization";
    case "SettingsMembers":
      return "/settings/members";
    case "SettingsWorkspaces":
      return "/settings/workspaces";
    case "SettingsApiKeys":
      return "/settings/api-keys";
    case "SettingsSecurity":
      return "/settings/security";
    case "SettingsBilling":
      return "/settings/billing";
    case "SettingsCli":
      return "/settings/cli";
    case "SettingsMcp":
      return "/settings/mcp";
    case "Admin":
      return "/admin";
    case "AdminFeedback":
      return "/admin/feedback";
    case "Onboarding":
      return "/onboarding";
    default:
      return "/dashboard";
  }
}

function extractRawSearch(url: string): string {
  const queryIndex = url.indexOf("?");
  if (queryIndex < 0) return "";
  const hashIndex = url.indexOf("#", queryIndex);
  return hashIndex < 0
    ? url.slice(queryIndex + 1)
    : url.slice(queryIndex + 1, hashIndex);
}

function buildOAuthQuery(search: {
  readonly response_type?: string | undefined;
  readonly client_id?: string | undefined;
  readonly redirect_uri?: string | undefined;
  readonly scope?: string | undefined;
  readonly state?: string | undefined;
  readonly code_challenge?: string | undefined;
  readonly code_challenge_method?: string | undefined;
  readonly resource?: string | undefined;
  readonly consent_code?: string | undefined;
  readonly sig?: string | undefined;
  readonly exp?: string | undefined;
}): string {
  const params = new URLSearchParams();
  const entries: ReadonlyArray<readonly [string, string | undefined]> = [
    ["response_type", search.response_type],
    ["client_id", search.client_id],
    ["redirect_uri", search.redirect_uri],
    ["scope", search.scope],
    ["state", search.state],
    ["code_challenge", search.code_challenge],
    ["code_challenge_method", search.code_challenge_method],
    ["resource", search.resource],
    ["consent_code", search.consent_code],
    ["sig", search.sig],
    ["exp", search.exp],
  ];
  for (const [key, value] of entries) {
    if (value !== undefined) params.set(key, value);
  }
  return params.toString();
}

const ShellOrgSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  role: Schema.String,
});

const SettingsRouterMessage = UiSchema.TaggedEnum({
  SelectedSettingsNav: { itemId: Schema.String },
});

const SettingsRouteView = Html.component({
  name: "SettingsRouteView",
  props: Schema.Struct({
    route: AppRoute,
    tenantId: Schema.String,
    admin: Schema.Boolean,
    owner: Schema.Boolean,
    userId: Schema.String,
    userName: Schema.String,
    userEmail: Schema.String,
    sessionId: Schema.String,
  }),
  model: Schema.Struct({}),
  message: SettingsRouterMessage,
}).make({
  init: () => ({}),
  update: ($, message) =>
    SettingsRouterMessage.match(message, {
      SelectedSettingsNav: ({ itemId }) => {
        const found = getNavItems({ group: "settings" }).find(
          (item) => item.id === itemId,
        );
        if (!found) return $.model;
        return $.run(
          Router.push(AppRoute, navItemToRoute(found)).pipe(Command.asNoop),
        );
      },
    }),
  view: (h) => {
    const { route, tenantId, admin, owner } = h.props;
    const resolvedTab =
      route._tag === "Settings" ? (route.search.tab ?? "profile") : route._tag;
    const layoutOptions = {
      route,
      onSelectPath: (itemId: string) =>
        SettingsRouterMessage.SelectedSettingsNav({ itemId }),
    };

    switch (resolvedTab) {
      case "SettingsOrganization":
      case "organization":
        return SettingsLayout(
          h,
          layoutOptions,
          SettingsOrganizationPage(h, {
            props: { tenantId, admin, owner },
          }),
        );
      case "SettingsMembers":
      case "members":
        return SettingsLayout(
          h,
          layoutOptions,
          SettingsMembersPage(h, {
            props: { tenantId, currentUserId: h.props.userId, admin },
          }),
        );
      case "SettingsWorkspaces":
      case "workspaces":
        return SettingsLayout(
          h,
          layoutOptions,
          SettingsWorkspacesPage(h, {
            props: { tenantId, admin },
          }),
        );
      case "SettingsApiKeys":
      case "api-keys":
        return SettingsLayout(
          h,
          layoutOptions,
          SettingsApiKeysPage(h, {
            props: { tenantId, admin },
          }),
        );
      case "SettingsSecurity":
      case "security":
        return SettingsLayout(
          h,
          layoutOptions,
          SettingsSecurityPage(h, {
            props: { currentSessionId: h.props.sessionId },
          }),
        );
      case "SettingsBilling":
      case "billing":
        return SettingsLayout(
          h,
          layoutOptions,
          LazyBillingPage(h, {
            props: { tenantId, admin },
            fallback: (result) => lazyFallback(h, result),
          }),
        );
      case "SettingsCli":
      case "cli":
        return SettingsLayout(
          h,
          layoutOptions,
          SettingsCliMcpPage(h, {
            props: { tenantId, mcp: false },
          }),
        );
      case "SettingsMcp":
      case "mcp":
        return SettingsLayout(
          h,
          layoutOptions,
          SettingsCliMcpPage(h, {
            props: { tenantId, mcp: true },
          }),
        );
      default:
        return SettingsLayout(
          h,
          layoutOptions,
          SettingsProfilePage(h, {
            props: {
              userName: h.props.userName,
              userEmail: h.props.userEmail,
            },
          }),
        );
    }
  },
});

const WorkbenchRouteView = Html.component({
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
          props: { tenantId, admin },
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
            initialSince: route.search.since,
            initialSource: route.search.source,
            initialStatus: route.search.status,
            initialSentiment: route.search.sentiment,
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

const WorkbenchEvents = UiSchema.TaggedEnum({
  SelectedOrganization: { orgId: Schema.String },
  ToggledTheme: {},
  RequestedSignOut: {},
});

const WorkbenchMessage = UiSchema.TaggedEnum({
  SelectedOrganization: { orgId: Schema.String },
  SelectedWorkspace: { workspaceId: Schema.String },
  ToggledTheme: {},
  RequestedSignOut: {},
  SyncedTenant: {},
});

const SyncTenantCommand = Command.make(
  "app/SyncTenant",
  {
    args: {
      tenantId: Schema.String,
      userId: Schema.String,
      userEmail: Schema.String,
    },
  },
  ({ tenantId, userId, userEmail }) =>
    Effect.sync(() => {
      setActiveTenantId(tenantId);
      syncProductAnalyticsIdentity({
        userId,
        email: userEmail,
        organizationId: tenantId,
      });
      syncWebSentryUser(userId);
      return WorkbenchMessage.SyncedTenant();
    }),
);

const TenantWorkbench = Html.component({
  name: "TenantWorkbench",
  props: Schema.Struct({
    route: AppRoute,
    orgId: Schema.String,
    orgName: Schema.String,
    orgRole: Schema.String,
    userId: Schema.String,
    userName: Schema.String,
    userEmail: Schema.String,
    sessionId: Schema.String,
    organizations: Schema.Array(ShellOrgSchema),
    modules: Schema.Array(Schema.String),
    theme: Schema.Literals(["light", "dark"]),
  }),
  model: Schema.Struct({
    selectedWorkspaceId: Schema.NullOr(Schema.String),
  }),
  message: WorkbenchMessage,
  events: WorkbenchEvents,
  queries: {
    workspaces: {
      query: WorkspacesQuery,
      args: ({ props }) => ({ tenantId: props.orgId }),
    },
    permissions: {
      query: PermissionsQuery,
      args: ({ props }) => ({ tenantId: props.orgId }),
    },
    capabilities: {
      query: CapabilitiesQuery,
      args: ({ props }) => ({ query: { tenantId: props.orgId } }),
    },
  },
}).make({
  init: ($) => {
    const initialWorkspace =
      $.props.route._tag === "Dashboard" && $.props.route.search.workspace
        ? $.props.route.search.workspace
        : null;
    return $.set({ selectedWorkspaceId: initialWorkspace }).run(
      SyncTenantCommand.make({
        tenantId: $.props.orgId,
        userId: $.props.userId,
        userEmail: $.props.userEmail,
      }),
    );
  },
  update: ($, message) =>
    WorkbenchMessage.match(message, {
      SyncedTenant: () => $.model,
      SelectedOrganization: ({ orgId }) =>
        $.emit(WorkbenchEvents.SelectedOrganization({ orgId })),
      SelectedWorkspace: ({ workspaceId }) =>
        $.evolve({ selectedWorkspaceId: workspaceId }),
      ToggledTheme: () => $.emit(WorkbenchEvents.ToggledTheme()),
      RequestedSignOut: () => $.emit(WorkbenchEvents.RequestedSignOut()),
    }),
  view: (h, model) => {
    const workspaces =
      h.queries.workspaces._tag === "Success"
        ? h.queries.workspaces.value.map((ws) => ({
            id: ws.id,
            name: ws.name,
          }))
        : [];
    const activeWorkspace =
      workspaces.find((ws) => ws.id === model.selectedWorkspaceId) ??
      workspaces[0];

    const perms =
      h.queries.permissions._tag === "Success"
        ? h.queries.permissions.value
        : undefined;
    const admin =
      perms !== undefined
        ? perms.admin
        : h.props.orgRole === "admin" || h.props.orgRole === "owner";
    const owner =
      perms !== undefined ? perms.owner : h.props.orgRole === "owner";
    const systemAdmin =
      h.queries.capabilities._tag === "Success" &&
      h.queries.capabilities.value.some(
        (cap) =>
          cap.access === "systemAdmin" || cap.id === "adminOrganizations",
      );

    return PageShell(h, {
      props: {
        route: h.props.route,
        orgId: h.props.orgId,
        orgName: h.props.orgName,
        workspaceId: activeWorkspace?.id,
        userName: h.props.userName,
        userEmail: h.props.userEmail,
        admin,
        systemAdmin,
        organizations: [...h.props.organizations],
        workspaces,
        modules: [...h.props.modules],
        theme: h.props.theme,
      },
      onEmit: {
        SelectedOrganization: ({ orgId }) =>
          WorkbenchMessage.SelectedOrganization({ orgId }),
        SelectedWorkspace: ({ workspaceId }) =>
          WorkbenchMessage.SelectedWorkspace({ workspaceId }),
        ToggledTheme: () => WorkbenchMessage.ToggledTheme(),
        RequestedSignOut: () => WorkbenchMessage.RequestedSignOut(),
      },
      slots: {
        content: WorkbenchRouteView(h, {
          props: {
            route: h.props.route,
            tenantId: h.props.orgId,
            workspaceName: activeWorkspace?.name ?? h.props.orgName,
            admin,
            owner,
            systemAdmin,
            userId: h.props.userId,
            userName: h.props.userName,
            userEmail: h.props.userEmail,
            sessionId: h.props.sessionId,
          },
        }),
      },
    });
  },
});

const AuthAppEvents = UiSchema.TaggedEnum({
  ToggledTheme: {},
  RequestedSignOut: {},
});

const AuthAppMessage = UiSchema.TaggedEnum({
  SelectedOrganization: { orgId: Schema.String },
  SyncedRouteOrg: { orgId: Schema.NullOr(Schema.String) },
  ToggledTheme: {},
  RequestedSignOut: {},
  RedirectOnboarding: {},
});

const routeOrgId = (route: AppRouteValue): string | null =>
  (route._tag === "Dashboard" || route._tag === "Billing") && route.search.org
    ? route.search.org
    : null;

const AuthenticatedApp = Html.component({
  name: "AuthenticatedApp",
  props: Schema.Struct({
    route: AppRoute,
    userId: Schema.String,
    userName: Schema.String,
    userEmail: Schema.String,
    sessionId: Schema.String,
    activeOrganizationId: Schema.NullOr(Schema.String),
    modules: Schema.Array(Schema.String),
    theme: Schema.Literals(["light", "dark"]),
  }),
  model: Schema.Struct({
    selectedOrgId: Schema.NullOr(Schema.String),
  }),
  message: AuthAppMessage,
  events: AuthAppEvents,
  queries: {
    organizations: {
      query: OrganizationsQuery,
      args: ({ props }) => (props.route._tag === "Onboarding" ? undefined : {}),
      onChange: (result) =>
        result._tag === "Success" && !result.waiting && result.value.length === 0
          ? AuthAppMessage.RedirectOnboarding()
          : undefined,
    },
  },
}).make({
  init: ($) => ({
    selectedOrgId: routeOrgId($.props.route) ?? $.props.activeOrganizationId,
  }),
  subscriptions: ({ props }) => [
    Router.subscription(AppRoute, props.route, (route) =>
      AuthAppMessage.SyncedRouteOrg({
        orgId: routeOrgId(route),
      }),
    ),
  ],
  update: ($, message) =>
    AuthAppMessage.match(message, {
      SelectedOrganization: ({ orgId }) => {
        // The session remembers the choice, so a reload or a new tab opens
        // any tenant page in this organization. If saving it fails, the
        // switch still applies to this tab.
        const remember = SetActiveOrganizationCommand.make({
          organizationId: orgId,
        }).pipe(
          Command.match({
            onSuccess: () => Component.noop,
            onFailure: () => Component.noop,
          }),
        );
        const selected = $.evolve({ selectedOrgId: orgId });
        const route = $.props.route;
        return route._tag === "Dashboard"
          ? selected.run(
              remember,
              AppNavigation.Dashboard.replace({ search: { org: orgId } }).pipe(
                Command.asNoop,
              ),
            )
          : route._tag === "Billing"
            ? selected.run(
                remember,
                AppNavigation.Billing.replace({
                  search: {
                    ...(route.search.tab !== undefined
                      ? { tab: route.search.tab }
                      : {}),
                    org: orgId,
                  },
                }).pipe(Command.asNoop),
              )
            : selected.run(remember);
      },
      SyncedRouteOrg: ({ orgId }) =>
        orgId !== null ? $.evolve({ selectedOrgId: orgId }) : $.model,
      ToggledTheme: () => $.emit(AuthAppEvents.ToggledTheme()),
      RequestedSignOut: () => $.emit(AuthAppEvents.RequestedSignOut()),
      RedirectOnboarding: () =>
        $.props.route._tag === "Onboarding"
          ? $.model
          : $.run(AppNavigation.Onboarding.replace().pipe(Command.asNoop)),
    }),
  view: (h, model) => {
    if (h.props.route._tag === "Onboarding") {
      return OnboardingPage(h, {});
    }
    const orgsResult = h.queries.organizations;
    if (!orgsResult || orgsResult._tag === "Initial") {
      return h.div.class("mx-auto max-w-4xl space-y-4 p-8").children(
        Skeleton(h, { class: "h-10 w-64" }),
        Skeleton(h, { class: "h-48 w-full rounded-xl" }),
      );
    }
    if (orgsResult._tag === "Failure") {
      const failureError = Cause.findErrorOption(orgsResult.cause);
      return h.div.class("mx-auto max-w-lg p-8").children(
        Alert(h, { variant: "destructive" }).children(
          Icon(h, AlertCircleIcon),
          AlertTitle(h).children("Unable to load organizations"),
          AlertDescription(h).children(
            failureError._tag === "Some"
              ? formatErrorMessage(failureError.value)
              : "Could not load organizations.",
          ),
        ),
      );
    }
    const organizations = orgsResult.value;
    if (organizations.length === 0) {
      if (orgsResult.waiting) {
        return h.div.class("mx-auto max-w-4xl space-y-4 p-8").children(
          Skeleton(h, { class: "h-10 w-64" }),
          Skeleton(h, { class: "h-48 w-full rounded-xl" }),
        );
      }
      return OnboardingPage(h, {});
    }
    const activeOrg =
      organizations.find((o) => o.id === model.selectedOrgId) ??
      organizations[0];

    return TenantWorkbench(h, {
      key: activeOrg.id,
      props: {
        route: h.props.route,
        orgId: activeOrg.id,
        orgName: activeOrg.name,
        orgRole: activeOrg.role,
        userId: h.props.userId,
        userName: h.props.userName,
        userEmail: h.props.userEmail,
        sessionId: h.props.sessionId,
        organizations: organizations.map((o) => ({
          id: o.id,
          name: o.name,
          role: o.role,
        })),
        modules: [...h.props.modules],
        theme: h.props.theme,
      },
      onEmit: {
        SelectedOrganization: ({ orgId }) =>
          AuthAppMessage.SelectedOrganization({ orgId }),
        ToggledTheme: () => AuthAppMessage.ToggledTheme(),
        RequestedSignOut: () => AuthAppMessage.RequestedSignOut(),
      },
    });
  },
});

const AppMessage = UiSchema.TaggedEnum({
  RouteChanged: { route: AppRoute, rawSearch: Schema.String },
  LocationSearchSynced: { rawSearch: Schema.String },
  ToggledTheme: {},
  RequestedSignOut: {},
  SignedOut: {},
  SessionUnauthenticated: {},
  RetriedSession: {},
});

const ClearTenantCommand = Command.make("app/ClearTenant", {}, () =>
  Effect.sync(() => {
    setActiveTenantId(null);
    syncProductAnalyticsIdentity(null);
    syncWebSentryUser(null);
    return Component.noop;
  }),
);

const TrackPageviewCommand = Command.make(
  "app/TrackPageview",
  { args: { pathname: Schema.String, search: Schema.String } },
  ({ pathname, search }) =>
    Effect.sync(() => {
      captureProductPageview(pathname, search);
      return Component.noop;
    }),
);

function currentBrowserPathname(): string {
  return typeof window !== "undefined" && window.location?.pathname
    ? window.location.pathname
    : "/";
}

const RefreshSessionCommand = Command.make("app/RefreshSession", {}, () =>
  SessionQuery.invalidate().pipe(Effect.as(Component.noop)),
);

export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({
    route: AppRoute,
    rawSearch: Schema.String,
    theme: Schema.Literals(["light", "dark"]),
  }),
  message: AppMessage,
  queries: {
    session: {
      query: SessionQuery,
      args: ({ model }) => (isPublicRoute(model.route) ? undefined : {}),
      onChange: (result) =>
        result._tag === "Success" && !result.waiting && result.value === null
          ? AppMessage.SessionUnauthenticated()
          : undefined,
    },
    modules: {
      query: ModulesQuery,
      args: ({ model }) => (isPublicRoute(model.route) ? undefined : {}),
    },
  },
}).make({
  init: ($) => {
    const initialBrowserSearch =
      typeof window !== "undefined" && window.location?.search.length > 1
        ? window.location.search.slice(1)
        : "";
    return $.set({
      route: $.props.route,
      rawSearch: initialBrowserSearch,
      theme: "light" as const,
    }).run(
      TrackPageviewCommand.make({
        pathname: currentBrowserPathname(),
        search: initialBrowserSearch,
      }),
    );
  },
  head: ({ model }) => [
    Head.titleTemplate((title) =>
      title.includes(project.name) ? title : `${title} | ${project.name}`,
    ),
    HtmlHead.htmlClass(model.theme === "dark" ? ["dark"] : []),
  ],
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route, location) =>
      AppMessage.RouteChanged({
        route,
        rawSearch: extractRawSearch(location.url),
      }),
    ),
    model.route._tag === "OAuthConsent" &&
      Subscription.make(
        "app/OAuthRawSearch",
        Stream.unwrap(
          Effect.map(Router.Router, (router) =>
            router.changes.pipe(
              Stream.map((location) =>
                AppMessage.LocationSearchSynced({
                  rawSearch: extractRawSearch(location.url),
                }),
              ),
            ),
          ),
        ),
      ),
  ],
  update: ($, message) =>
    AppMessage.match(message, {
      RouteChanged: ({ route, rawSearch }) => {
        const next = $.evolve({ route, rawSearch }).run(
          TrackPageviewCommand.make({
            pathname: currentBrowserPathname(),
            search: rawSearch,
          }),
        );
        if (isPublicRoute(route)) return next;
        const sessionResult = $.queries.session;
        if (
          sessionResult &&
          sessionResult._tag === "Success" &&
          !sessionResult.waiting &&
          sessionResult.value === null
        ) {
          const returnTo = routePathForReturnTo(route);
          return next.run(
            ClearTenantCommand.make({}).pipe(Command.asNoop),
            AppNavigation.SignIn.replace({ search: { returnTo } }).pipe(
              Command.asNoop,
            ),
          );
        }
        return next;
      },
      LocationSearchSynced: ({ rawSearch }) =>
        rawSearch === $.model.rawSearch ? $.model : $.evolve({ rawSearch }),
      ToggledTheme: () =>
        $.evolve({ theme: $.model.theme === "dark" ? "light" : "dark" }),
      RequestedSignOut: () =>
        $.run(
          SignOutCommand.make({}).pipe(
            Command.match({
              onSuccess: () => AppMessage.SignedOut(),
              onFailure: () => AppMessage.SignedOut(),
            }),
          ),
        ),
      SignedOut: () =>
        $.run(
          ClearTenantCommand.make({}).pipe(Command.asNoop),
          AppNavigation.SignIn.replace().pipe(Command.asNoop),
        ),
      SessionUnauthenticated: () => {
        if (isPublicRoute($.model.route)) return $.model;
        const returnTo = routePathForReturnTo($.model.route);
        return $.run(
          ClearTenantCommand.make({}).pipe(Command.asNoop),
          AppNavigation.SignIn.replace({ search: { returnTo } }).pipe(
            Command.asNoop,
          ),
        );
      },
      RetriedSession: () => $.run(RefreshSessionCommand.make({})),
    }),
  view: (h, model) => {
    const route = model.route;

    const renderBody = () => {
      switch (route._tag) {
        case "Home":
          return LandingPage(h, {});
        case "SignIn":
          return AuthPage(h, {
            props: { mode: "sign-in", returnTo: route.search.returnTo },
          });
        case "SignUp":
          return AuthPage(h, {
            props: { mode: "sign-up", returnTo: route.search.returnTo },
          });
        case "ForgotPassword":
          return PasswordRecoveryPage(h, { props: { mode: "forgot" } });
        case "ResetPassword":
          return PasswordRecoveryPage(h, {
            props: { mode: "reset", token: route.search.token },
          });
        case "PublicFeedback":
          return FeedbackPage(h, {
            props: { roadmap: false, embedded: false },
          });
        case "Roadmap":
          return FeedbackPage(h, {
            props: { roadmap: true, embedded: false },
          });
        case "Blog":
          return BlogPage(h, {});
        case "BlogArticle":
          return BlogArticlePage(h, {});
        case "Pricing":
          return PricingPage(h, {});
        case "Changelog":
          return ChangelogPage(h, {});
        case "Terms":
          return LegalPage(h, { props: { privacy: false } });
        case "Privacy":
          return LegalPage(h, { props: { privacy: true } });
        case "UnsubscribeToken":
          return UnsubscribePage(h, {
            props: {
              token: route.params.token,
              orgId: route.search.org ?? "",
            },
          });
        case "UnsubscribeQuery":
          return UnsubscribePage(h, {
            props: {
              token: route.search.token ?? "",
              orgId: route.search.org ?? "",
            },
          });
        case "EmailFeedback":
          return EmailFeedbackPage(h, {
            props: {
              token: route.search.token,
              initialReason: route.search.reason,
            },
          });
        case "Device":
          return DevicePage(h, {
            props: { initialCode: route.search.user_code },
          });
        case "OAuthConsent": {
          const rawBrowserSearch =
            typeof window !== "undefined" &&
            window.location?.pathname === "/authorize" &&
            window.location.search.length > 1
              ? window.location.search.slice(1)
              : "";
          const oauthQuery =
            model.rawSearch.length > 0
              ? model.rawSearch
              : rawBrowserSearch.length > 0
                ? rawBrowserSearch
                : buildOAuthQuery(route.search);
          return OAuthConsentPage(h, {
            props: {
              scope: route.search.scope,
              oauthQuery,
            },
          });
        }
        case "Invite":
          return InvitePage(h, {
            props: { invitationId: route.params.id },
          });
        case "NotFound":
          return NotFoundPage(h, {});
        default: {
          const sessionResult = h.queries.session;
          if (!sessionResult || sessionResult._tag === "Initial") {
            return h.div
              .class("mx-auto max-w-4xl space-y-4 p-8")
              .attr("aria-busy", "true")
              .children(
                Skeleton(h, { class: "h-10 w-64" }),
                Skeleton(h, { class: "h-48 w-full rounded-xl" }),
              );
          }
          // A failed refetch keeps its previous success, so a signed-in user
          // stays on their page through a transient session error.
          const knownSession = AsyncResult.value(sessionResult);
          if (Option.isNone(knownSession)) {
            const error = AsyncResult.isFailure(sessionResult)
              ? Cause.findErrorOption(sessionResult.cause)
              : Option.none();
            return h.main.class("mx-auto max-w-lg p-8").children(
              Alert(h, { variant: "destructive" }).children(
                Icon(h, AlertCircleIcon),
                AlertTitle(h).children("Unable to check your session"),
                AlertDescription(h).children(
                  Option.match(error, {
                    onNone: () => "Could not reach the sign-in service.",
                    onSome: formatErrorMessage,
                  }),
                ),
                AlertAction(h).children(
                  Button(h, {
                    variant: "outline",
                    size: "xs",
                    onPress: AppMessage.RetriedSession(),
                  }).children(Icon(h, RefreshCcwIcon, { class: "size-3" }), "Retry"),
                ),
              ),
            );
          }
          const session = knownSession.value;
          if (session === null) {
            const returnTo = routePathForReturnTo(route);
            return h.main
              .class("mx-auto max-w-md space-y-4 px-6 py-16 text-center")
              .children(
                h.p
                  .class("text-sm text-muted-foreground")
                  .children("Sign in required to access this workspace."),
                h.a
                  .class("text-sm font-medium underline underline-offset-4")
                  .attr("href", AppRoute.SignIn.href({ search: { returnTo } }))
                  .children("Continue to sign in"),
              );
          }
          const modules =
            h.queries.modules && h.queries.modules._tag === "Success"
              ? [...h.queries.modules.value]
              : [];
          return AuthenticatedApp(h, {
            props: {
              route,
              userId: session.user.id,
              userName: session.user.name,
              userEmail: session.user.email,
              sessionId: session.session.id,
              activeOrganizationId: session.session.activeOrganizationId,
              modules,
              theme: model.theme,
            },
            onEmit: {
              ToggledTheme: () => AppMessage.ToggledTheme(),
              RequestedSignOut: () => AppMessage.RequestedSignOut(),
            },
          });
        }
      }
    };

    return ToastProvider(h, {
      view: (toastProvider) =>
        h.div.class("min-h-svh bg-background text-foreground").children(
          renderBody(),
          Toaster(h, toastProvider, { closeButton: true }),
        ),
    });
  },
});
