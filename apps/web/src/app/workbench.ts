import { Effect, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { toast, ToastProvider } from "@/components/ui/sonner";
import {
  CapabilitiesQuery,
  SetActiveOrganizationCommand,
  SignOutCommand,
} from "@/features/auth/queries";
import { OnboardingPage } from "@/features/onboarding/onboarding-page";
import {
  OrganizationsQuery,
  PermissionsQuery,
  WorkspacesQuery,
} from "@/features/organization/queries";
import { setActiveTenantId } from "@/lib/app-client";
import { formatErrorMessage, formatFailure } from "@/lib/errors";
import { Icon } from "@/lib/icon";
import { AlertCircleIcon } from "@/lib/icons";
import { syncProductAnalyticsIdentity } from "@/lib/product-analytics";
import { AppNavigation, AppRoute, type AppRouteValue } from "@/lib/routes";
import { syncWebSentryUser } from "@/lib/sentry";
import { WorkbenchRouteView } from "./route-view";
import { PageShell } from "./shell";
import { ShellOrgSchema } from "./shell-events";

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
  SignedOut: {},
});

const AuthAppMessage = UiSchema.TaggedEnum({
  SelectedOrganization: { orgId: Schema.String },
  RememberFailed: { message: Schema.String },
  SyncedRouteOrg: { orgId: Schema.NullOr(Schema.String) },
  ToggledTheme: {},
  RequestedSignOut: {},
  SignedOut: {},
  SignOutFailed: { message: Schema.String },
  RedirectOnboarding: {},
});

const routeOrgId = (route: AppRouteValue): string | null =>
  (route._tag === "Dashboard" || route._tag === "Billing") && route.search.org
    ? route.search.org
    : null;

export const AuthenticatedApp = Html.component({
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
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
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
            onFailure: (error) =>
              AuthAppMessage.RememberFailed({
                message: formatErrorMessage(error),
              }),
          }),
        );
        const selected = $.evolve({ selectedOrgId: orgId });
        const route = $.props.route;
        if (route._tag === "Dashboard") {
          return selected.run(
            remember,
            AppNavigation.Dashboard.replace({ search: { org: orgId } }).pipe(
              Command.asNoop,
            ),
          );
        }
        if (route._tag === "Billing") {
          return selected.run(
            remember,
            AppNavigation.Billing.replace({ search: { org: orgId } }).pipe(
              Command.asNoop,
            ),
          );
        }
        return selected.run(remember);
      },
      RememberFailed: ({ message: description }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "remember-failed",
            title: "Your choice was not saved",
            description,
          }),
        ),
      SyncedRouteOrg: ({ orgId }) =>
        orgId !== null ? $.evolve({ selectedOrgId: orgId }) : $.model,
      ToggledTheme: () => $.emit(AuthAppEvents.ToggledTheme()),
      RequestedSignOut: () =>
        $.run(
          SignOutCommand.make({}).pipe(
            Command.match({
              onSuccess: () => AuthAppMessage.SignedOut(),
              onFailure: (error) =>
                AuthAppMessage.SignOutFailed({
                  message: formatErrorMessage(error),
                }),
            }),
          ),
        ),
      SignedOut: () => $.emit(AuthAppEvents.SignedOut()),
      SignOutFailed: ({ message: description }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "sign-out-failed",
            title: "You are still signed in",
            description,
          }),
        ),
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
      return h.div.class("mx-auto max-w-lg p-8").children(
        Alert(h, { variant: "destructive" }).children(
          Icon(h, AlertCircleIcon),
          AlertTitle(h).children("Unable to load organizations"),
          AlertDescription(h).children(formatFailure(orgsResult.cause)),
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
