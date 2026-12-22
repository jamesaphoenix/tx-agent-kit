import type { IconData } from "@/lib/icon";
import {
  BellIcon,
  BlocksIcon,
  BotIcon,
  CreditCardIcon,
  FileTextIcon,
  FolderCodeIcon,
  GitBranchIcon,
  HomeIcon,
  InboxIcon,
  LayoutGridIcon,
  LockKeyholeIcon,
  MessageCircleIcon,
  PieChartIcon,
  SendIcon,
  Settings2Icon,
  SettingsIcon,
  ShieldAlertIcon,
  SparklesIcon,
  TerminalIcon,
  UserIcon,
  UserPlusIcon,
} from "@/lib/icons";
import { AppRoute, type AppRouteTag, type AppRouteValue } from "@/lib/routes";

export type NavGroup = "workspace" | "operations" | "settings" | "admin" | "public";

export interface NavItem {
  readonly id: string;
  readonly title: string;
  readonly path: string;
  readonly routeTag: AppRouteTag;
  readonly group: NavGroup;
  readonly icon: IconData;
  readonly keywords: ReadonlyArray<string>;
  readonly module?: string | undefined;
  readonly adminOnly?: boolean | undefined;
  readonly systemAdminOnly?: boolean | undefined;
}

/**
 * Single source of truth navigation registry powering:
 * - Desktop rail and contextual sidebar
 * - Mobile drawer (auto-closing on every item selection)
 * - Cmd+K / Ctrl+K command palette
 */
export const NAV_ITEMS: ReadonlyArray<NavItem> = [
  // Primary workspace items
  {
    id: "dashboard",
    title: "Dashboard",
    path: AppRoute.Dashboard.href(),
    routeTag: "Dashboard",
    group: "workspace",
    icon: HomeIcon,
    keywords: ["overview", "home", "workspace"],
  },
  {
    id: "features",
    title: "Features",
    path: AppRoute.Features.href(),
    routeTag: "Features",
    group: "workspace",
    icon: SparklesIcon,
    keywords: ["feature board", "votes", "roadmap", "requests"],
  },
  {
    id: "feedback-admin",
    title: "Feedback",
    path: AppRoute.FeedbackAdmin.href(),
    routeTag: "FeedbackAdmin",
    group: "workspace",
    icon: MessageCircleIcon,
    keywords: ["feedback", "ideas", "moderation", "comments"],
  },
  {
    id: "credits",
    title: "Credits",
    path: AppRoute.Credits.href(),
    routeTag: "Credits",
    group: "workspace",
    icon: PieChartIcon,
    keywords: ["ledger", "usage", "balance", "spend cap"],
  },
  {
    id: "billing",
    title: "Billing",
    path: AppRoute.Billing.href(),
    routeTag: "Billing",
    group: "workspace",
    icon: CreditCardIcon,
    keywords: ["subscription", "invoices", "recharge", "stripe", "plan"],
  },
  {
    id: "notifications",
    title: "Notifications",
    path: AppRoute.Notifications.href(),
    routeTag: "Notifications",
    group: "workspace",
    icon: BellIcon,
    keywords: ["alerts", "inbox", "unread"],
  },

  // Operations & platform items (registered uniformly for sidebar, mobile drawer, and Cmd+K)
  {
    id: "email",
    title: "Email",
    path: AppRoute.Email.href(),
    routeTag: "Email",
    group: "operations",
    icon: InboxIcon,
    keywords: ["delivery", "previews", "preferences", "mail"],
  },
  {
    id: "campaigns",
    title: "Campaigns",
    path: AppRoute.Campaigns.href(),
    routeTag: "Campaigns",
    group: "operations",
    icon: SendIcon,
    keywords: ["email campaigns", "drip", "enroll"],
    module: "campaigns",
  },
  {
    id: "automations",
    title: "Automations",
    path: AppRoute.Automations.href(),
    routeTag: "Automations",
    group: "operations",
    icon: GitBranchIcon,
    keywords: ["schedules", "workflows", "rules"],
    module: "automations",
  },
  {
    id: "native-jobs",
    title: "Native jobs",
    path: AppRoute.NativeJobs.href(),
    routeTag: "NativeJobs",
    group: "operations",
    icon: BotIcon,
    keywords: ["rendering", "agent", "budget", "deliveries", "metered", "jobs"],
  },
  {
    id: "audit",
    title: "Audit",
    path: AppRoute.Audit.href(),
    routeTag: "Audit",
    group: "operations",
    icon: FileTextIcon,
    keywords: ["events", "outbox", "jobs", "logs", "activity"],
  },
  {
    id: "data",
    title: "Data",
    path: AppRoute.Data.href(),
    routeTag: "Data",
    group: "operations",
    icon: FolderCodeIcon,
    keywords: ["resource explorer", "catalog", "api", "crud", "operations"],
  },

  // Settings items (single canonical /settings/* paths)
  {
    id: "settings-profile",
    title: "Profile",
    path: AppRoute.SettingsProfile.href(),
    routeTag: "SettingsProfile",
    group: "settings",
    icon: UserIcon,
    keywords: ["account", "name", "email", "settings"],
  },
  {
    id: "settings-organization",
    title: "Organization",
    path: AppRoute.SettingsOrganization.href(),
    routeTag: "SettingsOrganization",
    group: "settings",
    icon: BlocksIcon,
    keywords: ["org", "rename", "transfer", "delete", "settings"],
  },
  {
    id: "settings-members",
    title: "Members",
    path: AppRoute.SettingsMembers.href(),
    routeTag: "SettingsMembers",
    group: "settings",
    icon: UserPlusIcon,
    keywords: ["team", "roles", "invitations", "invite"],
  },
  {
    id: "settings-workspaces",
    title: "Workspaces",
    path: AppRoute.SettingsWorkspaces.href(),
    routeTag: "SettingsWorkspaces",
    group: "settings",
    icon: LayoutGridIcon,
    keywords: ["teams", "workspaces", "projects"],
  },
  {
    id: "settings-api-keys",
    title: "API keys",
    path: AppRoute.SettingsApiKeys.href(),
    routeTag: "SettingsApiKeys",
    group: "settings",
    icon: LockKeyholeIcon,
    keywords: ["keys", "tokens", "scopes", "api", "integrations"],
  },
  {
    id: "settings-security",
    title: "Security",
    path: AppRoute.SettingsSecurity.href(),
    routeTag: "SettingsSecurity",
    group: "settings",
    icon: ShieldAlertIcon,
    keywords: ["password", "sessions", "devices", "security"],
  },
  {
    id: "settings-billing",
    title: "Billing settings",
    path: AppRoute.SettingsBilling.href(),
    routeTag: "SettingsBilling",
    group: "settings",
    icon: Settings2Icon,
    keywords: ["billing", "recharge", "spending limit"],
  },
  {
    id: "settings-cli",
    title: "CLI",
    path: AppRoute.SettingsCli.href(),
    routeTag: "SettingsCli",
    group: "settings",
    icon: TerminalIcon,
    keywords: ["cli", "terminal", "command line", "agent"],
  },
  {
    id: "settings-mcp",
    title: "MCP",
    path: AppRoute.SettingsMcp.href(),
    routeTag: "SettingsMcp",
    group: "settings",
    icon: BotIcon,
    keywords: ["mcp", "model context protocol", "agent", "tools"],
  },

  // System Admin
  {
    id: "admin",
    title: "Product admin",
    path: AppRoute.Admin.href(),
    routeTag: "Admin",
    group: "admin",
    icon: SettingsIcon,
    keywords: ["system admin", "all organizations"],
    module: "admin",
    systemAdminOnly: true,
  },
  {
    id: "admin-feedback",
    title: "Feedback Hub",
    path: AppRoute.AdminFeedback.href(),
    routeTag: "AdminFeedback",
    group: "admin",
    icon: MessageCircleIcon,
    keywords: ["feedback hub", "triage", "rankings", "reports", "system admin"],
    systemAdminOnly: true,
  },

  // Public board link
  {
    id: "public-feedback",
    title: "Public feedback board",
    path: AppRoute.PublicFeedback.href(),
    routeTag: "PublicFeedback",
    group: "public",
    icon: MessageCircleIcon,
    keywords: ["public", "roadmap", "community"],
  },
];

export interface NavFilterOptions {
  readonly modules?: ReadonlyArray<string> | undefined;
  readonly isAdmin?: boolean | undefined;
  readonly isSystemAdmin?: boolean | undefined;
  readonly group?: NavGroup | undefined;
}

export function getNavItems(
  options: NavFilterOptions = {},
): ReadonlyArray<NavItem> {
  const modules = options.modules ?? ["campaigns", "automations", "admin"];
  const isAdmin = options.isAdmin ?? true;
  const isSystemAdmin = options.isSystemAdmin ?? false;
  return NAV_ITEMS.filter((item) => {
    if (options.group !== undefined && item.group !== options.group) {
      return false;
    }
    if (item.module !== undefined && !modules.includes(item.module)) {
      return false;
    }
    if (item.adminOnly === true && !isAdmin) {
      return false;
    }
    if (item.systemAdminOnly === true && !isSystemAdmin) {
      return false;
    }
    return true;
  });
}

export function filterNavItems(
  items: ReadonlyArray<NavItem>,
  query: string,
): ReadonlyArray<NavItem> {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return items;
  return items.filter(
    (item) =>
      item.title.toLowerCase().includes(needle) ||
      item.path.toLowerCase().includes(needle) ||
      item.keywords.some((kw) => kw.toLowerCase().includes(needle)),
  );
}

const SETTINGS_TAB_NAV_IDS: Readonly<Record<string, string>> = {
  profile: "settings-profile",
  organization: "settings-organization",
  members: "settings-members",
  workspaces: "settings-workspaces",
  "api-keys": "settings-api-keys",
  security: "settings-security",
  billing: "settings-billing",
  cli: "settings-cli",
  mcp: "settings-mcp",
};

export function isNavItemActive(
  route: AppRouteValue,
  item: NavItem,
): boolean {
  if (route._tag === item.routeTag) return true;
  if (route._tag === "Settings") {
    const tab = route.search.tab ?? "profile";
    const activeId = Object.hasOwn(SETTINGS_TAB_NAV_IDS, tab)
      ? SETTINGS_TAB_NAV_IDS[tab]
      : "settings-profile";
    return item.id === activeId;
  }
  return false;
}

export function navItemToRoute(item: NavItem): AppRouteValue {
  switch (item.routeTag) {
    case "Dashboard":
      return AppRoute.Dashboard();
    case "Features":
      return AppRoute.Features();
    case "FeedbackAdmin":
      return AppRoute.FeedbackAdmin();
    case "Credits":
      return AppRoute.Credits();
    case "Billing":
      return AppRoute.Billing();
    case "Notifications":
      return AppRoute.Notifications();
    case "Email":
      return AppRoute.Email();
    case "Campaigns":
      return AppRoute.Campaigns();
    case "Automations":
      return AppRoute.Automations();
    case "NativeJobs":
      return AppRoute.NativeJobs();
    case "Audit":
      return AppRoute.Audit();
    case "Data":
      return AppRoute.Data();
    case "Settings":
      return AppRoute.Settings();
    case "SettingsProfile":
      return AppRoute.SettingsProfile();
    case "SettingsOrganization":
      return AppRoute.SettingsOrganization();
    case "SettingsMembers":
      return AppRoute.SettingsMembers();
    case "SettingsWorkspaces":
      return AppRoute.SettingsWorkspaces();
    case "SettingsApiKeys":
      return AppRoute.SettingsApiKeys();
    case "SettingsSecurity":
      return AppRoute.SettingsSecurity();
    case "SettingsBilling":
      return AppRoute.SettingsBilling();
    case "SettingsCli":
      return AppRoute.SettingsCli();
    case "SettingsMcp":
      return AppRoute.SettingsMcp();
    case "Admin":
      return AppRoute.Admin();
    case "AdminFeedback":
      return AppRoute.AdminFeedback();
    case "PublicFeedback":
      return AppRoute.PublicFeedback();
    default:
      return AppRoute.Dashboard();
  }
}
