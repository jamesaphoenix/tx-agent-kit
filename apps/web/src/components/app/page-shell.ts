import { project } from "@tx-agent-kit/config";
import { Schema } from "effect";
import { Command, Router, UiSchema, type View } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Command as CommandMenu,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandRoot,
  CommandShortcut,
} from "@/components/ui/command";
import { Dialog } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Icon, type IconData } from "@/lib/icon";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  BlocksIcon,
  BookOpenIcon,
  ChevronLeftIcon,
  HomeIcon,
  LogOutIcon,
  MenuIcon,
  MessageCircleIcon,
  MoonIcon,
  PanelLeftIcon,
  SearchIcon,
  SettingsIcon,
  ShieldAlertIcon,
  SunIcon,
  TerminalIcon,
} from "@/lib/icons";
import {
  filterNavItems,
  getNavItems,
  isNavItemActive,
  navItemToRoute,
  type NavItem,
} from "@/lib/nav-registry";
import { cn } from "@/lib/utils";
import {
  AppNavigation,
  AppRoute,
  isSettingsRoute,
  type AppRouteValue,
} from "@/routes";

export function Brand<Msg>(h: Html.H<Msg>) {
  return h.a
    .class("inline-flex items-center gap-2.5 text-sm font-semibold tracking-tight")
    .attr("href", AppRoute.Home.href())
    .children(
      h.span
        .class(
          "flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground",
        )
        .children(Icon(h, BlocksIcon, { class: "size-4" })),
      project.name,
    );
}

export function AdminGate<Msg, R = never>(
  h: Html.H<Msg>,
  options: {
    readonly allowed: boolean;
    readonly message?: string | undefined;
  },
  ...children: ReadonlyArray<View.Content<Msg, R> | undefined>
) {
  if (!options.allowed) {
    return Alert(h).children(
      Icon(h, ShieldAlertIcon),
      AlertTitle(h).children("Administrator access required"),
      AlertDescription(h).children(
        options.message ??
          "Ask an organization administrator to manage this section.",
      ),
    );
  }
  return h.div.class("space-y-6").children(...children);
}

export function PublicShell<Msg, R = never>(
  h: Html.H<Msg>,
  options: {
    readonly onNavigate?: ((route: AppRouteValue) => Msg) | undefined;
  },
  ...children: ReadonlyArray<View.Content<Msg, R> | undefined>
) {
  const navLink = (href: string, label: string, route: AppRouteValue, cls?: string) => {
    const a = h.a
      .class(cn("text-muted-foreground hover:text-foreground", cls))
      .attr("href", href)
      .children(label);
    return options.onNavigate
      ? a.on("click", options.onNavigate(route), { preventDefault: true })
      : a;
  };

  return h.div.class("flex min-h-svh flex-col bg-background").children(
    h.header
      .class("mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-6")
      .children(
        Brand(h),
        h.nav
          .class("flex items-center gap-6 text-sm")
          .attr("aria-label", "Public navigation")
          .children(
            navLink(AppRoute.Roadmap.href(), "Roadmap", AppRoute.Roadmap(), "hidden sm:block"),
            navLink(AppRoute.PublicFeedback.href(), "Feedback", AppRoute.PublicFeedback(), "hidden sm:block"),
            navLink(AppRoute.Blog.href(), "Blog", AppRoute.Blog(), "hidden sm:block"),
            h.a
              .class(buttonVariants({ variant: "secondary", size: "default" }))
              .attr("href", AppRoute.Dashboard.href())
              .children("Open app", Icon(h, ArrowUpRightIcon, { class: "size-3.5" })),
          ),
      ),
    h.div.class("flex-1").children(...children),
    h.footer
      .class(
        "mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-4 border-t border-border px-6 py-8 text-xs text-muted-foreground",
      )
      .children(
        h.span.children(`© ${new Date().getFullYear()} ${project.name}`),
        h.div.class("flex gap-4").children(
          navLink(AppRoute.Privacy.href(), "Privacy", AppRoute.Privacy()),
          navLink(AppRoute.Terms.href(), "Terms", AppRoute.Terms()),
          navLink(AppRoute.Changelog.href(), "Changelog", AppRoute.Changelog()),
        ),
        h.a
          .class("hover:text-foreground")
          .attr("href", `mailto:${project.supportEmail}`)
          .children("Contact support"),
      ),
  );
}

export function AuthLayout<Msg, R = never>(
  h: Html.H<Msg>,
  options: {
    readonly title: string;
    readonly description: string;
    readonly icon?: IconData | undefined;
    readonly backHref?: string | undefined;
    readonly backLabel?: string | undefined;
    readonly footer?: View.Content<Msg, R> | undefined;
  },
  ...children: ReadonlyArray<View.Content<Msg, R>>
) {
  return h.div.class("auth-backdrop flex min-h-dvh flex-col").children(
    h.header.class("px-6 py-4 sm:px-8").children(Brand(h)),
    h.main
      .class("flex flex-1 items-center justify-center px-5 py-2")
      .children(
        h.div.class("w-full max-w-[420px]").children(
          Card(h, {
            class:
              "gap-0 rounded-2xl border-border/80 bg-card/95 p-6 shadow-[0_24px_60px_-24px_rgb(0_0_0/0.12)] backdrop-blur-sm sm:p-7 dark:shadow-[0_24px_60px_-24px_rgb(0_0_0/0.65)]",
          })
            .attr("aria-labelledby", "auth-heading")
            .children(
              h.div.class("relative flex items-center justify-center pb-3").children(
                h.a
                  .class(
                    "absolute left-0 inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground",
                  )
                  .attr("href", options.backHref ?? AppRoute.Home.href())
                  .children(
                    Icon(h, ArrowLeftIcon, { class: "size-3.5" }),
                    options.backLabel ?? "Back",
                  ),
                h.span
                  .class(
                    "flex size-10 items-center justify-center rounded-xl border border-border bg-muted/70 text-foreground shadow-xs",
                  )
                  .children(
                    Icon(h, options.icon ?? BlocksIcon, { class: "size-4" }),
                  ),
              ),
              CardHeader(h, { class: "px-0 pb-4 text-center" }).children(
                CardTitle(h).children(
                  h.h1
                    .attrs({ id: "auth-heading" })
                    .class("text-xl font-semibold tracking-tight sm:text-2xl")
                    .children(options.title),
                ),
                CardDescription(h, { class: "mt-1 text-sm" }).children(
                  options.description,
                ),
              ),
              CardContent(h, { class: "px-0" }).children(...children),
              options.footer !== undefined
                ? h.div
                    .class(
                      "mt-4 border-t border-border/70 pt-3.5 text-center text-sm text-muted-foreground",
                    )
                    .children(options.footer)
                : undefined,
              h.p
                .class(
                  "mt-2.5 text-center text-xs leading-5 text-muted-foreground/85",
                )
                .children(
                  "By continuing, you agree to our ",
                  h.a
                    .class("underline underline-offset-4 hover:text-foreground")
                    .attr("href", AppRoute.Terms.href())
                    .children("Terms"),
                  " and ",
                  h.a
                    .class("underline underline-offset-4 hover:text-foreground")
                    .attr("href", AppRoute.Privacy.href())
                    .children("Privacy Policy"),
                  ".",
                ),
            ),
        ),
      ),
    h.footer
      .class("px-6 py-3 text-center text-xs text-muted-foreground")
      .children(
        h.a
          .class("hover:text-foreground")
          .attr("href", AppRoute.Privacy.href())
          .children("Privacy"),
        h.span.class("mx-3").children("·"),
        h.a
          .class("hover:text-foreground")
          .attr("href", AppRoute.Terms.href())
          .children("Terms"),
      ),
  );
}

export function SimpleAppFrame<Msg, R = never>(
  h: Html.H<Msg>,
  options: {
    readonly backHref?: string | undefined;
    readonly backLabel?: string | undefined;
  },
  ...children: ReadonlyArray<View.Content<Msg, R>>
) {
  return h.div.class("min-h-svh bg-muted/25").children(
    h.header.class("border-b border-border bg-background").children(
      h.div
        .class("mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-6")
        .children(
          Brand(h),
          h.a
            .class(buttonVariants({ variant: "ghost" }))
            .attr("href", options.backHref ?? AppRoute.Dashboard.href())
            .children(
              Icon(h, ArrowLeftIcon, { class: "size-4" }),
              options.backLabel ?? "Back to app",
            ),
        ),
    ),
    h.main.class("mx-auto max-w-4xl px-6 py-10 sm:py-12").children(...children),
  );
}

const ShellOrgSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  role: Schema.String,
});

const ShellWorkspaceSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
});

export const PageShellProps = Schema.Struct({
  route: AppRoute,
  orgId: Schema.String,
  orgName: Schema.String,
  workspaceId: Schema.optional(Schema.String),
  userName: Schema.String,
  userEmail: Schema.String,
  admin: Schema.Boolean,
  systemAdmin: Schema.optional(Schema.Boolean),
  organizations: Schema.Array(ShellOrgSchema),
  workspaces: Schema.Array(ShellWorkspaceSchema),
  modules: Schema.Array(Schema.String),
  theme: Schema.Literals(["light", "dark"]),
});

export const PageShellEvents = UiSchema.TaggedEnum({
  SelectedOrganization: { orgId: Schema.String },
  SelectedWorkspace: { workspaceId: Schema.String },
  ToggledTheme: {},
  RequestedSignOut: {},
});
export type PageShellEvents = typeof PageShellEvents.Type;

export const PageShellMessage = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  OpenedMobileDrawer: {},
  ClosedMobileDrawer: {},
  OpenedPalette: {},
  ClosedPalette: {},
  ToggledPalette: {},
  UpdatedPaletteQuery: { value: Schema.String },
  SelectedNavItem: { itemId: Schema.String },
  SelectedPaletteValue: { value: Schema.String },
  PickedOrganization: { orgId: Schema.String },
  PickedWorkspace: { workspaceId: Schema.String },
  ClickedTheme: {},
  ClickedSignOut: {},
});
export type PageShellMessage = typeof PageShellMessage.Type;

function initials(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .map((part) => part[0] ?? "")
      .slice(0, 2)
      .join("")
      .toUpperCase() || "U"
  );
}

function renderSidebarNavList(
  h: Html.H<PageShellMessage>,
  route: AppRouteValue,
  items: ReadonlyArray<NavItem>,
  label: string,
  navLabel: string,
) {
  return h.div.class("space-y-1").children(
    h.p
      .class(
        "px-2 py-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground",
      )
      .children(label),
    h.nav.attr("aria-label", navLabel).children(
      h.ul.class("flex flex-col gap-0.5").children(
        items.map((item) => {
          const active = isNavItemActive(route, item);
          return h.li.key(item.id).children(
            h.a
              .class(
                cn(
                  "flex h-9 items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors",
                  active
                    ? "bg-sidebar-accent font-semibold text-sidebar-accent-foreground"
                    : "text-sidebar-foreground/80 hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground",
                ),
              )
              .attrs({
                href: item.path,
                "aria-current": active ? "page" : undefined,
                "data-nav-item": item.id,
              })
              .on(
                "click",
                PageShellMessage.SelectedNavItem({ itemId: item.id }),
                { preventDefault: true },
              )
              .children(
                Icon(h, item.icon, { class: "size-4 shrink-0" }),
                h.span.class("truncate").children(item.title),
              ),
          );
        }),
      ),
    ),
  );
}

/**
 * Full-viewport CSS Grid SaaS workbench shell:
 * - Global header with mobile sheet trigger, Cmd+K search, organization picker, theme toggle, account link
 * - Left rail + contextual sidebar using single `nav-registry.ts` (zero nested `<nav>` elements)
 * - Auto-closing mobile drawer + Cmd+K command palette searching all nav items & workspaces
 */
export const PageShell = Html.component({
  name: "PageShell",
  props: PageShellProps,
  model: Schema.Struct({
    sidebarOpen: Schema.Boolean,
    mobileDrawerOpen: Schema.Boolean,
    paletteOpen: Schema.Boolean,
    paletteQuery: Schema.String,
  }),
  message: PageShellMessage,
  events: PageShellEvents,
  slots: ["content"],
}).make({
  init: () => ({
    sidebarOpen: true,
    mobileDrawerOpen: false,
    paletteOpen: false,
    paletteQuery: "",
  }),
  update: ($, message) =>
    PageShellMessage.match(message, {
      ToggledSidebar: () => $.evolve({ sidebarOpen: !$.model.sidebarOpen }),
      OpenedMobileDrawer: () => $.evolve({ mobileDrawerOpen: true }),
      ClosedMobileDrawer: () => $.evolve({ mobileDrawerOpen: false }),
      OpenedPalette: () => $.evolve({ paletteOpen: true, paletteQuery: "" }),
      ClosedPalette: () => $.evolve({ paletteOpen: false, paletteQuery: "" }),
      ToggledPalette: () =>
        $.evolve({
          paletteOpen: !$.model.paletteOpen,
          paletteQuery: "",
        }),
      UpdatedPaletteQuery: ({ value }) => $.evolve({ paletteQuery: value }),
      SelectedNavItem: ({ itemId }) => {
        const items = getNavItems({
          modules: $.props.modules,
          isAdmin: $.props.admin,
          isSystemAdmin: $.props.systemAdmin ?? false,
        });
        const found = items.find((item) => item.id === itemId);
        if (!found) {
          return $.evolve({ mobileDrawerOpen: false, paletteOpen: false });
        }
        return $.evolve({
          mobileDrawerOpen: false,
          paletteOpen: false,
          paletteQuery: "",
        }).run(Router.push(AppRoute, navItemToRoute(found)).pipe(Command.asNoop));
      },
      SelectedPaletteValue: ({ value }) => {
        if (value.startsWith("workspace:")) {
          const workspaceId = value.slice("workspace:".length);
          return $.evolve({
            paletteOpen: false,
            paletteQuery: "",
            mobileDrawerOpen: false,
          })
            .emit(PageShellEvents.SelectedWorkspace({ workspaceId }))
            .run(
              AppNavigation.Dashboard.push({
                search: { org: $.props.orgId, workspace: workspaceId },
              }).pipe(Command.asNoop),
            );
        }
        const items = getNavItems({
          modules: $.props.modules,
          isAdmin: $.props.admin,
          isSystemAdmin: $.props.systemAdmin ?? false,
        });
        const found = items.find((item) => `page:${item.id}` === value);
        if (!found) {
          return $.evolve({ paletteOpen: false, paletteQuery: "" });
        }
        return $.evolve({
          paletteOpen: false,
          paletteQuery: "",
          mobileDrawerOpen: false,
        }).run(Router.push(AppRoute, navItemToRoute(found)).pipe(Command.asNoop));
      },
      PickedOrganization: ({ orgId }) => {
        if (orgId === "__create__") {
          return $.evolve({ mobileDrawerOpen: false }).run(
            AppNavigation.Onboarding.push().pipe(Command.asNoop),
          );
        }
        return $.evolve({ mobileDrawerOpen: false }).emit(
          PageShellEvents.SelectedOrganization({ orgId }),
        );
      },
      PickedWorkspace: ({ workspaceId }) => {
        if (workspaceId === "__manage__") {
          return $.evolve({ mobileDrawerOpen: false }).run(
            AppNavigation.SettingsWorkspaces.push().pipe(Command.asNoop),
          );
        }
        return $.evolve({ mobileDrawerOpen: false }).emit(
          PageShellEvents.SelectedWorkspace({ workspaceId }),
        );
      },
      ClickedTheme: () => $.emit(PageShellEvents.ToggledTheme()),
      ClickedSignOut: () =>
        $.evolve({ mobileDrawerOpen: false }).emit(
          PageShellEvents.RequestedSignOut(),
        ),
    }),
  subscriptions: () => [
    HtmlSubscription.onDocument(
      "keydown",
      ({ key, meta, ctrl }) => {
        if (!(meta || ctrl)) return undefined;
        const lower = key.toLowerCase();
        if (lower === "k") return PageShellMessage.ToggledPalette();
        if (lower === "b") return PageShellMessage.ToggledSidebar();
        return undefined;
      },
      { preventDefault: true },
    ),
  ],
  view: (h, model) => {
    const settingsActive = isSettingsRoute(h.props.route);
    const allNav = getNavItems({
      modules: h.props.modules,
      isAdmin: h.props.admin,
      isSystemAdmin: h.props.systemAdmin ?? false,
    });
    const workspaceNav = allNav.filter((item) => item.group === "workspace");
    const operationsNav = allNav.filter((item) => item.group === "operations");
    const settingsNav = allNav.filter((item) => item.group === "settings");
    const adminNav = allNav.filter((item) => item.group === "admin");

    const filteredPaletteNav = filterNavItems(allNav, model.paletteQuery);
    const paletteNeedle = model.paletteQuery.trim().toLowerCase();
    const filteredWorkspaces =
      paletteNeedle.length === 0
        ? h.props.workspaces
        : h.props.workspaces.filter((ws) =>
            ws.name.toLowerCase().includes(paletteNeedle),
          );
    // A pick emits the item's label as text, and nothing when the query already equals it,
    // so each label is a unique key rather than the visible title.
    const paletteItems = [
      ...filteredPaletteNav.map((item) => ({
        value: item.id,
        label: `page:${item.id}`,
        group: "pages",
      })),
      ...filteredWorkspaces.map((ws) => ({
        value: `workspace:${ws.id}`,
        label: `workspace:${ws.id}`,
        group: "workspaces",
      })),
    ];

    const workspaceSwitcher = NativeSelect(h, {
      value: h.props.workspaceId ?? h.props.workspaces[0]?.id ?? "",
      onChange: ({ value }) =>
        PageShellMessage.PickedWorkspace({ workspaceId: value }),
      class: "w-full",
    })
      .attr("aria-label", "Switch workspace")
      .children([
        ...h.props.workspaces.map((ws) =>
          NativeSelectOption(h)
            .key(ws.id)
            .attr("value", ws.id)
            .children(ws.name),
        ),
        NativeSelectOption(h)
          .key("__manage__")
          .attr("value", "__manage__")
          .children("Manage workspaces..."),
      ]);

    const sidebarInner = (isMobile: boolean) =>
      h.div.class("flex h-full flex-col").children(
        h.div
          .class(
            cn(
              "border-b border-sidebar-border px-3 py-3",
              isMobile ? "space-y-3 pt-4" : "space-y-2",
            ),
          )
          .children(
            h.div
              .class(
                cn(
                  "flex items-center justify-between",
                  isMobile && "min-h-6 pr-8",
                ),
              )
              .children(
                h.span
                  .class(
                    "text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground",
                  )
                  .children("Workspace"),
              ),
            workspaceSwitcher,
          ),
        h.div.class("flex-1 space-y-4 overflow-y-auto px-2 py-3").children(
          isMobile
            ? h.div.class("space-y-4").children(
                renderSidebarNavList(
                  h,
                  h.props.route,
                  workspaceNav,
                  "General",
                  "Mobile workspace navigation",
                ),
                renderSidebarNavList(
                  h,
                  h.props.route,
                  operationsNav,
                  "Operations",
                  "Mobile operations navigation",
                ),
                renderSidebarNavList(
                  h,
                  h.props.route,
                  settingsNav,
                  "Settings",
                  "Mobile settings navigation",
                ),
              )
            : settingsActive
              ? renderSidebarNavList(
                  h,
                  h.props.route,
                  settingsNav,
                  "Settings",
                  "Settings navigation",
                )
              : h.div.class("space-y-4").children(
                  renderSidebarNavList(
                    h,
                    h.props.route,
                    workspaceNav,
                    "General",
                    "Workspace navigation",
                  ),
                  renderSidebarNavList(
                    h,
                    h.props.route,
                    operationsNav,
                    "Operations",
                    "Operations navigation",
                  ),
                ),
          adminNav.length > 0
            ? renderSidebarNavList(
                h,
                h.props.route,
                adminNav,
                "Administration",
                isMobile ? "Mobile admin navigation" : "Admin navigation",
              )
            : undefined,
        ),
        h.div.class("border-t border-sidebar-border p-3 space-y-1").children(
          Button(h, {
            variant: "ghost",
            size: "sm",
            class: "w-full justify-start text-muted-foreground",
            onPress: PageShellMessage.ClickedSignOut(),
          }).children(Icon(h, LogOutIcon, { class: "size-4" }), "Sign out"),
        ),
      );

    return h.div
      .class("app-workbench bg-background text-foreground")
      .attr("data-app-workbench", "true")
      .children(
        // Global header
        h.header
          .class(
            "flex h-14 items-center gap-3 border-b border-border bg-background px-3 md:px-5",
          )
          .attr("data-app-header", "true")
          .children(
            Button(h, {
              variant: "ghost",
              size: "icon-sm",
              class: "md:hidden",
              onPress: PageShellMessage.OpenedMobileDrawer(),
            })
              .attrs({ "aria-label": "Open navigation menu" })
              .children(Icon(h, MenuIcon, { class: "size-4" })),
            h.div.class("hidden shrink-0 md:block md:w-[228px]").children(Brand(h)),
            Button(h, {
              variant: "outline",
              class:
                "h-8 min-w-0 flex-1 justify-start gap-2 bg-muted/40 font-normal text-muted-foreground shadow-none md:max-w-sm",
              onPress: PageShellMessage.OpenedPalette(),
            })
              .attr("aria-label", "Search the app")
              .children(
                Icon(h, SearchIcon, { class: "size-3.5" }),
                h.span
                  .class("hidden lg:inline")
                  .children("Search pages and workspaces"),
                h.span.class("lg:hidden").children("Search"),
                Kbd(h, { class: "ml-auto hidden sm:inline-flex" }).children(
                  "⌘K",
                ),
              ),
            h.div.class("ml-auto flex items-center gap-2").children(
              h.div.class("w-[148px] sm:w-[208px]").children(
                NativeSelect(h, {
                  value: h.props.orgId,
                  onChange: ({ value }) =>
                    PageShellMessage.PickedOrganization({ orgId: value }),
                  class: "w-full",
                })
                  .attr("aria-label", "Switch organization")
                  .children([
                    ...h.props.organizations.map((org) =>
                      NativeSelectOption(h)
                        .key(org.id)
                        .attr("value", org.id)
                        .children(org.name),
                    ),
                    NativeSelectOption(h)
                      .key("__create__")
                      .attr("value", "__create__")
                      .children("+ Create organization"),
                  ]),
              ),
              Button(h, {
                variant: "ghost",
                size: "icon-sm",
                onPress: PageShellMessage.ClickedTheme(),
              })
                .attr("aria-label", "Toggle color theme")
                .children(
                  Icon(h, h.props.theme === "dark" ? SunIcon : MoonIcon, {
                    class: "size-4",
                  }),
                ),
              h.a
                .class(
                  "inline-flex size-8 items-center justify-center rounded-full bg-muted text-xs font-medium text-foreground ring-1 ring-border hover:bg-accent",
                )
                .attrs({
                  href: AppRoute.SettingsProfile.href(),
                  "aria-label": `Account settings for ${h.props.userName}`,
                })
                .on(
                  "click",
                  PageShellMessage.SelectedNavItem({
                    itemId: "settings-profile",
                  }),
                  { preventDefault: true },
                )
                .children(initials(h.props.userName)),
            ),
          ),

        // Workbench body: CSS Grid (Rail + Contextual Sidebar + Main Content)
        h.div
          .class("app-workbench-body min-h-0")
          .attr("data-sidebar-open", model.sidebarOpen ? "true" : "false")
          .children(
            // Narrow desktop navigation rail
            h.nav
              .class(
                "relative hidden flex-col items-center gap-2 border-r border-border bg-background py-3 md:flex",
              )
              .attr("aria-label", "Main navigation")
              .children(
                Button(h, {
                  variant: "ghost",
                  size: "icon",
                  class: "text-muted-foreground hover:text-foreground",
                  onPress: PageShellMessage.ToggledSidebar(),
                })
                  .attrs({
                    "aria-label": "Toggle Sidebar",
                    "aria-expanded": model.sidebarOpen ? "true" : "false",
                    title: model.sidebarOpen
                      ? "Collapse sidebar (⌘B)"
                      : "Expand sidebar (⌘B)",
                  })
                  .children(Icon(h, PanelLeftIcon, { class: "size-[18px]" })),
                h.a
                  .class(
                    cn(
                      buttonVariants({ variant: "ghost", size: "icon" }),
                      !settingsActive
                        ? "bg-accent text-accent-foreground"
                        : "text-muted-foreground",
                    ),
                  )
                  .attrs({
                    href: AppRoute.Dashboard.href(),
                    "aria-label": "Workspace",
                    "aria-current": !settingsActive ? "page" : undefined,
                  })
                  .on(
                    "click",
                    PageShellMessage.SelectedNavItem({ itemId: "dashboard" }),
                    { preventDefault: true },
                  )
                  .children(Icon(h, HomeIcon, { class: "size-[18px]" })),
                h.a
                  .class(
                    cn(
                      buttonVariants({ variant: "ghost", size: "icon" }),
                      settingsActive
                        ? "bg-accent text-accent-foreground"
                        : "text-muted-foreground",
                    ),
                  )
                  .attrs({
                    href: AppRoute.SettingsProfile.href(),
                    "aria-label": "Settings",
                    "aria-current": settingsActive ? "page" : undefined,
                  })
                  .on(
                    "click",
                    PageShellMessage.SelectedNavItem({
                      itemId: "settings-profile",
                    }),
                    { preventDefault: true },
                  )
                  .children(Icon(h, SettingsIcon, { class: "size-[18px]" })),
                h.div.class("mt-auto flex flex-col gap-2").children(
                  h.a
                    .class(
                      cn(
                        buttonVariants({ variant: "ghost", size: "icon" }),
                        "text-muted-foreground",
                      ),
                    )
                    .attrs({
                      href: AppRoute.PublicFeedback.href(),
                      "aria-label": "Public feedback board",
                    })
                    .children(
                      Icon(h, MessageCircleIcon, { class: "size-[18px]" }),
                    ),
                ),
              ),

            // Desktop contextual sidebar (smooth animated grid slide)
            h.aside
              .class(
                cn(
                  "relative hidden min-h-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground transition-[border-color] duration-200 md:flex",
                  model.sidebarOpen
                    ? "border-r border-sidebar-border"
                    : "border-r-0",
                ),
              )
              .attrs({
                "data-slot": "sidebar",
                "aria-hidden": model.sidebarOpen ? undefined : "true",
                inert: model.sidebarOpen ? undefined : "",
              })
              .children(
                h.div
                  .class(
                    cn(
                      "flex h-full w-[228px] flex-col transition-[opacity,transform] duration-200 ease-out",
                      model.sidebarOpen
                        ? "translate-x-0 opacity-100"
                        : "-translate-x-2 opacity-0 pointer-events-none",
                    ),
                  )
                  .children(sidebarInner(false)),
              ),

            // Main content inset (square outer surface, zero margin/shadow)
            h.div
              .class("relative flex min-h-0 min-w-0 flex-col bg-muted/20")
              .attr("data-slot", "sidebar-inset")
              .children(
                // Sleek edge slider handle along the sidebar seam
                Button(h, {
                  variant: "outline",
                  size: "icon-xs",
                  class:
                    "absolute top-1/2 -left-3 z-20 hidden size-6 -translate-y-1/2 rounded-full bg-background/95 text-muted-foreground shadow-xs opacity-60 transition-all hover:opacity-100 hover:scale-105 hover:text-foreground md:inline-flex",
                  onPress: PageShellMessage.ToggledSidebar(),
                })
                  .attrs({
                    "aria-label": model.sidebarOpen
                      ? "Collapse navigation sidebar"
                      : "Expand navigation sidebar",
                    title: model.sidebarOpen
                      ? "Collapse sidebar (⌘B)"
                      : "Expand sidebar (⌘B)",
                  })
                  .children(
                    Icon(h, ChevronLeftIcon, {
                      class: cn(
                        "size-3.5 transition-transform duration-200",
                        !model.sidebarOpen && "rotate-180",
                      ),
                    }),
                  ),
                h.div
                  .class("min-h-0 flex-1 overflow-y-auto")
                  .attr("data-app-page", "true")
                  .children(h.slots.content),
              ),
          ),

        // Compact status bar footer
        h.footer
          .class(
            "flex h-7 items-center justify-between gap-3 border-t border-border bg-muted/30 px-4 text-[10px] text-muted-foreground",
          )
          .attr("data-app-status", "true")
          .children(
            h.span.class("flex min-w-0 items-center gap-1.5").children(
              h.span.class("size-1.5 shrink-0 rounded-full bg-primary"),
              h.span.class("truncate").children(h.props.orgName),
              h.span
                .class("hidden sm:inline")
                .children("/ Workspace console"),
            ),
            h.div.class("flex shrink-0 items-center gap-4").children(
              h.a
                .class("inline-flex items-center gap-1 hover:text-foreground")
                .attr("href", AppRoute.SettingsCli.href())
                .on(
                  "click",
                  PageShellMessage.SelectedNavItem({ itemId: "settings-cli" }),
                  { preventDefault: true },
                )
                .children(Icon(h, TerminalIcon, { class: "size-3" }), "CLI & MCP"),
              h.a
                .class(
                  "hidden items-center gap-1 hover:text-foreground sm:inline-flex",
                )
                .attr("href", AppRoute.Changelog.href())
                .children(Icon(h, BookOpenIcon, { class: "size-3" }), "Changelog"),
            ),
          ),

        // Responsive Mobile Drawer Sheet
        Sheet(h, {
          key: "mobile-nav-sheet",
          props: { open: model.mobileDrawerOpen },
          onEmit: {
            RequestedOpen: () => PageShellMessage.OpenedMobileDrawer(),
            RequestedClose: () => PageShellMessage.ClosedMobileDrawer(),
            Settled: () => undefined,
          },
          view: (sheet) =>
            SheetContent(h, sheet, {
              side: "left",
              class: "w-72 p-0 bg-sidebar text-sidebar-foreground",
            }).children(
              SheetHeader(h, { class: "sr-only" }).children(
                SheetTitle(h, sheet).children("Navigation"),
                SheetDescription(h, sheet).children(
                  "Switch workspaces and navigate application sections.",
                ),
              ),
              sidebarInner(true),
            ),
        }),

        // Cmd+K Command Palette Dialog
        Dialog(h, {
          key: "command-palette-dialog",
          props: { open: model.paletteOpen },
          onEmit: {
            RequestedOpen: () => PageShellMessage.OpenedPalette(),
            RequestedClose: () => PageShellMessage.ClosedPalette(),
            Settled: () => undefined,
          },
          view: (dialog) =>
            CommandDialog(h, dialog, {
              title: "Search the app",
              description: "Jump to any page, operation, or workspace.",
            }).children(
              CommandMenu(h, {
                key: "command-palette-menu",
                props: {
                  open: true,
                  inline: true,
                  filter: "none",
                  autoHighlight: true,
                  value: model.paletteQuery,
                  items: paletteItems,
                },
                onEmit: (event) => {
                  if (event._tag === "Updated") {
                    if (event.reason === "item-press") {
                      return PageShellMessage.SelectedPaletteValue({
                        value: event.value,
                      });
                    }
                    return PageShellMessage.UpdatedPaletteQuery({
                      value: event.value,
                    });
                  }
                  return undefined;
                },
                view: (command) =>
                  CommandRoot(h, command).children(
                    CommandInput(h, command).attrs({
                      "aria-label": "Search pages and workspaces",
                      placeholder: "Search pages, Native jobs, Data, settings...",
                    }),
                    CommandList(h, command).children(
                      CommandEmpty(h, command).children(
                        "No pages or workspaces match your search.",
                      ),
                      filteredPaletteNav.length > 0
                        ? CommandGroup(h, command, {
                            group: "pages",
                            heading: "Pages",
                          }).children(
                            filteredPaletteNav.map((item) =>
                              CommandItem(h, command, {
                                value: item.id,
                              })
                                .key(item.id)
                                .children(
                                  Icon(h, item.icon, { class: "size-4" }),
                                  h.span.children(item.title),
                                  CommandShortcut(h, {
                                    class: "capitalize tracking-normal",
                                  }).children(item.group),
                                ),
                            ),
                          )
                        : undefined,
                      filteredWorkspaces.length > 0
                        ? CommandGroup(h, command, {
                            group: "workspaces",
                            heading: "Workspaces",
                          }).children(
                            filteredWorkspaces.map((ws) =>
                              CommandItem(h, command, {
                                value: `workspace:${ws.id}`,
                              })
                                .key(`workspace:${ws.id}`)
                                .children(
                                  Icon(h, HomeIcon, { class: "size-4" }),
                                  h.span.children(ws.name),
                                  CommandShortcut(h, {
                                    class: "tracking-normal",
                                  }).children("Switch"),
                                ),
                            ),
                          )
                        : undefined,
                    ),
                    h.div
                      .class(
                        "flex items-center justify-between border-t border-border bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground",
                      )
                      .children(
                        h.div.class("flex items-center gap-3").children(
                          h.span.class("inline-flex items-center gap-1").children(
                            Kbd(h).children("↑↓"),
                            "Navigate",
                          ),
                          h.span.class("inline-flex items-center gap-1").children(
                            Kbd(h).children("↵"),
                            "Open",
                          ),
                        ),
                        h.span.class("inline-flex items-center gap-1").children(
                          Kbd(h).children("Esc"),
                          "Close",
                        ),
                      ),
                  ),
              }),
            ),
        }),
      );
  },
});
