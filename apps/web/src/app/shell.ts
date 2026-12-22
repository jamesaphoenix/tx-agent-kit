import { Schema } from "effect";
import { Command, Router } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Icon } from "@/lib/icon";
import { ChevronLeftIcon } from "@/lib/icons";
import { AppNavigation, AppRoute } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { navItemToRoute } from "./navigation";
import { PageShellEvents, PageShellMessage, PageShellProps } from "./shell-events";
import { shellFooter, shellHeader } from "./shell-header";
import { shellNavItems } from "./shell-nav";
import { shellPalette } from "./shell-palette";
import { shellRail, shellSidebar } from "./shell-sidebar";

/**
 * Full-viewport CSS Grid SaaS workbench shell:
 * - Global header with mobile sheet trigger, Cmd+K search, organization picker, theme toggle, account link
 * - Left rail + contextual sidebar using single `navigation.ts` (zero nested `<nav>` elements)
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
        const items = shellNavItems($.props);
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
        const items = shellNavItems($.props);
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
    return h.div
      .class("app-workbench bg-background text-foreground")
      .attr("data-app-workbench", "true")
      .children(
        shellHeader(h, h.props),

        // Workbench body: CSS Grid (Rail + Contextual Sidebar + Main Content)
        h.div
          .class("app-workbench-body min-h-0")
          .attr("data-sidebar-open", model.sidebarOpen ? "true" : "false")
          .children(
            shellRail(h, h.props.route, model.sidebarOpen),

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
                  .children(shellSidebar(h, h.props, false)),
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

        shellFooter(h, h.props),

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
              shellSidebar(h, h.props, true),
            ),
        }),

        shellPalette(h, h.props, {
          open: model.paletteOpen,
          query: model.paletteQuery,
        }),
      );
  },
});
