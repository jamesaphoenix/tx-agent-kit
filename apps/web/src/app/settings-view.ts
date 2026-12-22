import { Schema } from "effect";
import { Command, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { SettingsProfilePage } from "@/features/account/profile-page";
import { SettingsSecurityPage } from "@/features/account/security-page";
import { SettingsApiKeysPage } from "@/features/api-keys/api-keys-page";
import { SettingsCliMcpPage } from "@/features/api-keys/cli-mcp-page";
import { SettingsMembersPage } from "@/features/organization/members-page";
import { SettingsOrganizationPage } from "@/features/organization/organization-page";
import { SettingsWorkspacesPage } from "@/features/organization/workspaces-page";
import { AppRoute } from "@/lib/routes";
import { LazyBillingPage, lazyFallback } from "./lazy-pages";
import { getNavItems, navItemToRoute } from "./navigation";
import { SettingsLayout } from "./settings-layout";

const SettingsRouterMessage = UiSchema.TaggedEnum({
  SelectedSettingsNav: { itemId: Schema.String },
});

export const SettingsRouteView = Html.component({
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
