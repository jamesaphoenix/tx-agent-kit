import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { AppRoute, type AppRouteValue } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { getNavItems, isNavItemActive } from "./navigation";

/**
 * Clean flat Settings tab navigation bar (strictly ONE <nav> element, zero nested <nav>).
 */
export function SettingsLayout<Msg, R = never>(
  h: Html.H<Msg>,
  options: {
    readonly route: AppRouteValue;
    readonly onSelectPath?: ((itemId: string) => Msg) | undefined;
  },
  ...children: ReadonlyArray<View.Content<Msg, R> | undefined>
) {
  const settingsItems = getNavItems({ group: "settings" });
  return h.div.class("flex flex-col").children(
    h.div
      .class("flex h-11 shrink-0 items-stretch border-b border-border bg-background px-5 md:px-7")
      .children(
        h.nav
          .attr("aria-label", "Settings sections")
          .class("no-scrollbar flex min-w-0 items-stretch gap-5 overflow-x-auto pr-4 text-xs")
          .children(
            settingsItems.map((item) => {
              const active = isNavItemActive(options.route, item);
              const link = h.a
                .key(item.id)
                .class(
                  cn(
                    "flex shrink-0 items-center border-b-2 font-medium transition-colors",
                    active
                      ? "border-primary text-primary"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  ),
                )
                .attrs({
                  href: AppRoute.print(item.route),
                  "aria-current": active ? "page" : undefined,
                })
                .children(item.title);
              return options.onSelectPath
                ? link.on("click", options.onSelectPath(item.id), {
                    preventDefault: true,
                  })
                : link;
            }),
          ),
      ),
    h.div.class("space-y-6 px-5 pb-8 md:px-7").children(...children),
  );
}
