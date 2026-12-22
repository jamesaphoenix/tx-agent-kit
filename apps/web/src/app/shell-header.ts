import { Html } from "effect/ui/html";
import { Brand } from "@/components/shared/public-shell";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { SendFeedbackDialog } from "@/features/feedback/components/send-feedback-dialog";
import { Icon } from "@/lib/icon";
import {
  BookOpenIcon,
  MenuIcon,
  MoonIcon,
  SearchIcon,
  SunIcon,
  TerminalIcon,
} from "@/lib/icons";
import { AppRoute } from "@/lib/routes";
import { PageShellMessage, type PageShellProps } from "./shell-events";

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

/** Menu button, brand, search, organization picker and account link. */
export function shellHeader(
  h: Html.H<PageShellMessage>,
  props: PageShellProps,
) {
  return h.header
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
            value: props.orgId,
            onChange: ({ value }) =>
              PageShellMessage.PickedOrganization({ orgId: value }),
            class: "w-full",
          })
            .attr("aria-label", "Switch organization")
            .children([
              ...props.organizations.map((org) =>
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
            Icon(h, props.theme === "dark" ? SunIcon : MoonIcon, {
              class: "size-4",
            }),
          ),
        h.a
          .class(
            "inline-flex size-8 items-center justify-center rounded-full bg-muted text-xs font-medium text-foreground ring-1 ring-border hover:bg-accent",
          )
          .attrs({
            href: AppRoute.SettingsProfile.href(),
            "aria-label": `Account settings for ${props.userName}`,
          })
          .on(
            "click",
            PageShellMessage.SelectedNavItem({
              itemId: "settings-profile",
            }),
            { preventDefault: true },
          )
          .children(initials(props.userName)),
      ),
    );
}

/** Status bar: current organization, feedback and help links. */
export function shellFooter(
  h: Html.H<PageShellMessage>,
  props: PageShellProps,
) {
  return h.footer
    .class(
      "flex h-7 items-center justify-between gap-3 border-t border-border bg-muted/30 px-4 text-[10px] text-muted-foreground",
    )
    .attr("data-app-status", "true")
    .children(
      h.span.class("flex min-w-0 items-center gap-1.5").children(
        h.span.class("size-1.5 shrink-0 rounded-full bg-primary"),
        h.span.class("truncate").children(props.orgName),
        h.span
          .class("hidden sm:inline")
          .children("/ Workspace console"),
      ),
      h.div.class("flex shrink-0 items-center gap-4").children(
        SendFeedbackDialog(h, { props: { compact: true } }),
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
    );
}
