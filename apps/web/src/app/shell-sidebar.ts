import { Html } from "effect/ui/html";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Icon } from "@/lib/icon";
import {
  HomeIcon,
  LogOutIcon,
  MessageCircleIcon,
  PanelLeftIcon,
  SettingsIcon,
} from "@/lib/icons";
import { AppRoute, isSettingsRoute, type AppRouteValue } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { isNavItemActive, type NavItem } from "./navigation";
import { PageShellMessage, type PageShellProps } from "./shell-events";
import { shellNavItems } from "./shell-nav";

interface SidebarNavSection {
  readonly route: AppRouteValue;
  readonly items: ReadonlyArray<NavItem>;
  readonly label: string;
  readonly navLabel: string;
}

function renderSidebarNavList(
  h: Html.H<PageShellMessage>,
  section: SidebarNavSection,
) {
  return h.div.class("space-y-1").children(
    h.p
      .class(
        "px-2 py-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground",
      )
      .children(section.label),
    h.nav.attr("aria-label", section.navLabel).children(
      h.ul.class("flex flex-col gap-0.5").children(
        section.items.map((item) => {
          const active = isNavItemActive(section.route, item);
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
                href: AppRoute.print(item.route),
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

function renderWorkspaceHeader(
  h: Html.H<PageShellMessage>,
  props: PageShellProps,
  isMobile: boolean,
) {
  const workspaceSwitcher = NativeSelect(h, {
    value: props.workspaceId ?? props.workspaces[0]?.id ?? "",
    onChange: ({ value }) =>
      PageShellMessage.PickedWorkspace({ workspaceId: value }),
    class: "w-full",
  })
    .attr("aria-label", "Switch workspace")
    .children([
      ...props.workspaces.map((ws) =>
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

  return h.div
    .class(
      cn(
        "border-b border-sidebar-border px-3 py-3",
        isMobile ? "space-y-3 pt-4" : "space-y-2",
      ),
    )
    .children(
      h.div
        .class(
          cn("flex items-center justify-between", isMobile && "min-h-6 pr-8"),
        )
        .children(
          h.span
            .class(
              "text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground",
            )
            .children("Workspace"),
        ),
      workspaceSwitcher,
    );
}

function renderSidebarNavGroups(
  h: Html.H<PageShellMessage>,
  props: PageShellProps,
  isMobile: boolean,
) {
  const allNav = shellNavItems(props);
  const workspaceNav = allNav.filter((item) => item.group === "workspace");
  const operationsNav = allNav.filter((item) => item.group === "operations");
  const settingsNav = allNav.filter((item) => item.group === "settings");
  const route = props.route;

  if (isMobile) {
    return h.div.class("space-y-4").children(
      renderSidebarNavList(h, {
        route,
        items: workspaceNav,
        label: "General",
        navLabel: "Mobile workspace navigation",
      }),
      renderSidebarNavList(h, {
        route,
        items: operationsNav,
        label: "Operations",
        navLabel: "Mobile operations navigation",
      }),
      renderSidebarNavList(h, {
        route,
        items: settingsNav,
        label: "Settings",
        navLabel: "Mobile settings navigation",
      }),
    );
  }

  if (isSettingsRoute(route)) {
    return renderSidebarNavList(h, {
      route,
      items: settingsNav,
      label: "Settings",
      navLabel: "Settings navigation",
    });
  }

  return h.div.class("space-y-4").children(
    renderSidebarNavList(h, {
      route,
      items: workspaceNav,
      label: "General",
      navLabel: "Workspace navigation",
    }),
    renderSidebarNavList(h, {
      route,
      items: operationsNav,
      label: "Operations",
      navLabel: "Operations navigation",
    }),
  );
}

/** Workspace switcher and navigation. The mobile drawer lists every group at once. */
export function shellSidebar(
  h: Html.H<PageShellMessage>,
  props: PageShellProps,
  isMobile: boolean,
) {
  const adminNav = shellNavItems(props).filter(
    (item) => item.group === "admin",
  );

  return h.div.class("flex h-full flex-col").children(
    renderWorkspaceHeader(h, props, isMobile),
    h.div.class("flex-1 space-y-4 overflow-y-auto px-2 py-3").children(
      renderSidebarNavGroups(h, props, isMobile),
      adminNav.length > 0
        ? renderSidebarNavList(h, {
            route: props.route,
            items: adminNav,
            label: "Administration",
            navLabel: isMobile ? "Mobile admin navigation" : "Admin navigation",
          })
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
}

/** Narrow desktop rail: sidebar toggle, workspace, settings and feedback. */
export function shellRail(
  h: Html.H<PageShellMessage>,
  route: AppRouteValue,
  sidebarOpen: boolean,
) {
  const settingsActive = isSettingsRoute(route);
  return h.nav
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
          "aria-expanded": sidebarOpen ? "true" : "false",
          title: sidebarOpen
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
    );
}
