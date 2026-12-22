import { Schema } from "effect";
import { Route, Router } from "effect/ui";

const optString = Schema.optional(Schema.String);

/** Rows per page. The API takes 1 to 100; the address bar can ask for no other number. */
const optPageSize = Schema.optional(
  Schema.NumberFromString.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 100 })),
);

export const AppRoute = Route.union(
  {
    // Public routes
    Home: Route.make("/"),
    SignIn: Route.make("/sign-in", { search: { returnTo: optString } }),
    SignUp: Route.make("/sign-up", { search: { returnTo: optString } }),
    ForgotPassword: Route.make("/forgot-password"),
    ResetPassword: Route.make("/reset-password", {
      search: { token: optString },
    }),
    PublicFeedback: Route.make("/feedback", {
      search: { q: optString, status: optString },
    }),
    Roadmap: Route.make("/roadmap", { search: { q: optString } }),
    Blog: Route.make("/blog"),
    BlogArticle: Route.make("/blog/a-small-start"),
    Pricing: Route.make("/pricing"),
    Changelog: Route.make("/changelog"),
    Terms: Route.make("/terms"),
    Privacy: Route.make("/privacy"),
    UnsubscribeToken: Route.make("/unsubscribe/:token", {
      params: { token: Schema.String },
      search: { org: optString },
    }),
    UnsubscribeQuery: Route.make("/unsubscribe", {
      search: { org: optString, token: optString },
    }),
    EmailFeedback: Route.make("/email/feedback", {
      search: { token: optString, reason: optString },
    }),
    Device: Route.make("/device", { search: { user_code: optString } }),
    OAuthConsent: Route.make("/authorize", {
      search: {
        response_type: optString,
        client_id: optString,
        redirect_uri: optString,
        scope: optString,
        state: optString,
        code_challenge: optString,
        code_challenge_method: optString,
        resource: optString,
        consent_code: optString,
        sig: optString,
        exp: optString,
      },
    }),
    Invite: Route.make("/invite/:id", { params: { id: Schema.String } }),

    // Authenticated application routes
    Onboarding: Route.make("/onboarding"),
    Dashboard: Route.make("/dashboard", {
      search: { org: optString, workspace: optString },
    }),
    Features: Route.make("/features", { search: { limit: optPageSize } }),
    FeedbackAdmin: Route.make("/feedback-admin", {
      search: { q: optString, status: optString },
    }),
    Credits: Route.make("/credits", { search: { limit: optPageSize } }),
    Billing: Route.make("/billing", {
      search: { tab: optString, org: optString, checkout: optString },
    }),
    Notifications: Route.make("/notifications"),
    Email: Route.make("/email"),
    Campaigns: Route.make("/campaigns"),
    Automations: Route.make("/automations"),
    NativeJobs: Route.make("/native-jobs", {
      search: { status: optString, target: optString, jobId: optString },
    }),
    Audit: Route.make("/audit", { search: { limit: optPageSize } }),
    Data: Route.make("/data", {
      search: { group: optString, operation: optString, q: optString },
    }),

    // Settings routes
    Settings: Route.make("/settings", { search: { tab: optString } }),
    SettingsProfile: Route.make("/settings/profile"),
    SettingsOrganization: Route.make("/settings/organization"),
    SettingsMembers: Route.make("/settings/members"),
    SettingsWorkspaces: Route.make("/settings/workspaces"),
    SettingsApiKeys: Route.make("/settings/api-keys"),
    SettingsSecurity: Route.make("/settings/security"),
    SettingsBilling: Route.make("/settings/billing"),
    SettingsCli: Route.make("/settings/cli"),
    SettingsMcp: Route.make("/settings/mcp"),

    // System admin
    Admin: Route.make("/admin"),
    AdminFeedback: Route.make("/admin/feedback", {
      search: {
        since: optString,
        source: optString,
        status: optString,
        sentiment: optString,
        q: optString,
      },
    }),

    // Catch-all
    NotFound: Route.make("/*"),
  },
);

export type AppRouteValue = typeof AppRoute.Type;

export type AppRouteTag = AppRouteValue["_tag"];

export const AppNavigation = Router.navigable(AppRoute);

export const PUBLIC_ROUTE_TAGS: ReadonlySet<AppRouteTag> = new Set<AppRouteTag>([
  "Home",
  "SignIn",
  "SignUp",
  "ForgotPassword",
  "ResetPassword",
  "PublicFeedback",
  "Roadmap",
  "Blog",
  "BlogArticle",
  "Pricing",
  "Changelog",
  "Terms",
  "Privacy",
  "UnsubscribeToken",
  "UnsubscribeQuery",
  "EmailFeedback",
  "Device",
  "OAuthConsent",
  "Invite",
  "NotFound",
]);

export const SETTINGS_ROUTE_TAGS: ReadonlySet<AppRouteTag> =
  new Set<AppRouteTag>([
    "Settings",
    "SettingsProfile",
    "SettingsOrganization",
    "SettingsMembers",
    "SettingsWorkspaces",
    "SettingsApiKeys",
    "SettingsSecurity",
    "SettingsBilling",
    "SettingsCli",
    "SettingsMcp",
  ]);

export function isPublicRoute(route: AppRouteValue): boolean {
  return PUBLIC_ROUTE_TAGS.has(route._tag);
}

export function isSettingsRoute(route: AppRouteValue): boolean {
  return SETTINGS_ROUTE_TAGS.has(route._tag);
}
