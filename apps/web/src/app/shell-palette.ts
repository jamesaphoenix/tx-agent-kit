import { Html } from "effect/ui/html";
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
import { Icon } from "@/lib/icon";
import { HomeIcon } from "@/lib/icons";
import { filterNavItems } from "./navigation";
import { PageShellMessage, type PageShellProps } from "./shell-events";
import { shellNavItems } from "./shell-nav";

/** Cmd+K search over pages and workspaces. */
export function shellPalette(
  h: Html.H<PageShellMessage>,
  props: PageShellProps,
  state: { readonly open: boolean; readonly query: string },
) {
  const allNav = shellNavItems(props);
  const filteredPaletteNav = filterNavItems(allNav, state.query);
  const paletteNeedle = state.query.trim().toLowerCase();
  const filteredWorkspaces =
    paletteNeedle.length === 0
      ? props.workspaces
      : props.workspaces.filter((ws) =>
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

  return Dialog(h, {
    key: "command-palette-dialog",
    props: { open: state.open },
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
            value: state.query,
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
  });
}
