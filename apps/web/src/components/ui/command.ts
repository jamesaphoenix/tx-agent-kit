import type { Component } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Autocomplete } from "effect/ui/kit"
import { Icon } from "@/lib/icon"
import { CheckIcon, SearchIcon } from "@/lib/icons"
import { cn } from "@/lib/utils"
import { type DialogParts, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/overlays/dialog"

/**
 * A command menu: an input that filters a list of commands as you type, with
 * the arrow keys and Enter to run one. shadcn/ui builds it on cmdk; this one
 * is the kit's `Autocomplete` drawn inline (`inline: true`), which keeps the
 * text in your Model and emits `Updated`. Draw the parts below in its `view`
 * and draw `command.items`, the filtered list.
 *
 * ```ts
 * Command(h, {
 *   props: { open: true, inline: true, value: model.query, items: commands },
 *   onEmit: { Updated: ({ value }) => Message.UpdatedQuery({ value }), ... },
 *   view: (command) =>
 *     CommandRoot(h, command).children(
 *       CommandInput(h, command).attr("placeholder", "Type a command or search..."),
 *       CommandList(h, command).children(...)
 *     )
 * })
 * ```
 */
export { Autocomplete as Command }

export type CommandParts = Component.Headless.Parts<typeof Autocomplete>

interface ClassOption {
  readonly class?: string | undefined
}

/** The box around the input and the list. */
export const CommandRoot = <Msg>(h: Html.H<Msg>, _command: CommandParts, options: ClassOption = {}) =>
  h.div.class(cn("bg-popover text-popover-foreground rounded-xl! p-1 flex size-full flex-col overflow-hidden", options.class)).attr("data-slot", "command")

/** The search input, with its icon. Name it with `aria-label` or `placeholder`. */
export const CommandInput = <Msg>(h: Html.H<Msg>, command: CommandParts, options: ClassOption = {}) =>
  command
    .input(
      h.input.class(
        cn(
          "h-full w-full py-2 text-sm rounded-none border-0 bg-transparent shadow-none ring-0 focus-visible:ring-0 disabled:bg-transparent aria-invalid:ring-0 dark:bg-transparent dark:disabled:bg-transparent min-w-0 flex-1 outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
          options.class
        )
      )
    )
    .attr("data-slot", "command-input")
    .forward((input) =>
      h.div.class("p-1.5 pb-1").attr("data-slot", "command-input-wrapper").children(
        command
          .inputGroup(h.div.class("group/input-group border-input dark:bg-input/30 has-[[data-slot=input-group-control]:focus-visible]:border-ring has-[[data-slot=input-group-control]:focus-visible]:ring-ring/50 has-[[data-slot][aria-invalid=true]]:ring-destructive/20 has-[[data-slot][aria-invalid=true]]:border-destructive dark:has-[[data-slot][aria-invalid=true]]:ring-destructive/40 has-disabled:bg-input/50 dark:has-disabled:bg-input/80 h-10 rounded-lg border transition-colors in-data-[slot=combobox-content]:focus-within:border-inherit in-data-[slot=combobox-content]:focus-within:ring-0 has-disabled:opacity-50 has-[[data-slot=input-group-control]:focus-visible]:ring-3 has-[[data-slot][aria-invalid=true]]:ring-3 has-[>[data-align=block-end]]:h-auto has-[>[data-align=block-end]]:flex-col has-[>[data-align=block-start]]:h-auto has-[>[data-align=block-start]]:flex-col has-[>[data-align=block-end]]:[&>input]:pt-3 has-[>[data-align=block-start]]:[&>input]:pb-3 has-[>[data-align=inline-end]]:[&>input]:pr-2 has-[>[data-align=inline-start]]:[&>input]:pl-2 bg-input/30 border-input/40 h-10! rounded-lg! shadow-none! *:data-[slot=input-group-addon]:pl-2.5! relative flex w-full min-w-0 items-center outline-none"))
          .attr("data-slot", "input-group")
          .children(
            input,
            h.div
              .class("text-muted-foreground h-auto gap-2 py-2 text-sm font-medium group-data-[disabled=true]/input-group:opacity-50 [&>kbd]:rounded-[calc(var(--radius)-5px)] [&>svg:not([class*='size-'])]:size-4 pl-2.5 has-[>button]:ml-[-0.3rem] has-[>kbd]:ml-[-0.15rem] order-first flex cursor-text items-center justify-center select-none")
              .attrs({ "data-slot": "input-group-addon", "data-align": "inline-start" })
              .children(Icon(h, SearchIcon, { class: "size-4 shrink-0 opacity-60" }))
          )
      )
    )

/** The list of commands. Chain the items, groups and a `CommandEmpty` on it. */
export const CommandList = <Msg>(h: Html.H<Msg>, command: CommandParts, options: ClassOption = {}) =>
  command
    .list(h.div.class(cn("no-scrollbar min-h-[220px] max-h-72 scroll-py-1 outline-none overflow-x-hidden overflow-y-auto", options.class)))
    .attr("data-slot", "command-list")

/** What the list shows while nothing matches: `CommandEmpty(h, command).children("No results found.")`. */
export const CommandEmpty = <Msg>(h: Html.H<Msg>, command: CommandParts, options: ClassOption = {}) =>
  command.empty(h.div.class(cn("py-6 text-center text-sm empty:hidden", options.class))).attr("data-slot", "command-empty")

/**
 * The items whose `group` is `group`, under a `heading`:
 * `CommandGroup(h, command, { group: "suggestions", heading: "Suggestions" }).children(...)`.
 */
export const CommandGroup = <Msg>(
  h: Html.H<Msg>,
  command: CommandParts,
  options: ClassOption & { readonly group: string; readonly heading?: string | undefined }
) =>
  command
    .group({ element: h.div.class(cn("text-foreground **:[[cmdk-group-heading]]:text-muted-foreground overflow-hidden p-1 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium", options.class)), group: options.group })
    .attr("data-slot", "command-group")
    .forward((group) =>
      options.heading === undefined
        ? group
        : group.children(
          // The style reads cmdk's attribute for the heading.
          command.groupLabel({ element: h.div.attr("cmdk-group-heading", ""), group: options.group }).children(options.heading)
        )
    )

/** A line between groups. */
export const CommandSeparator = <Msg>(h: Html.H<Msg>, command: CommandParts, options: ClassOption = {}) =>
  command.separator(h.div.class(cn("bg-border -mx-1 h-px", options.class))).attr("data-slot", "command-separator")

/**
 * A command. Its value must be in the root's `items`; picking it emits
 * `Updated` with its label. `checked` draws a tick at its end.
 */
export const CommandItem = <Msg>(
  h: Html.H<Msg>,
  command: CommandParts,
  options: ClassOption & { readonly value: string; readonly checked?: boolean | undefined }
) =>
  command
    .item({
      element: h.div.class(
        cn(
          "data-selected:bg-muted data-selected:text-foreground data-selected:*:[svg]:text-foreground relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none in-data-[slot=dialog-content]:rounded-lg! [&_svg:not([class*='size-'])]:size-4 group/command-item data-highlighted:bg-muted data-highlighted:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
          options.class
        )
      ),
      value: options.value
    })
    .attrs({ "data-slot": "command-item", "data-checked": options.checked === true ? "true" : undefined })
    .forward((item) =>
      options.checked === undefined
        ? item
        : item.children(
          Icon(h, CheckIcon, {
            class:
              "ml-auto opacity-0 group-has-data-[slot=command-shortcut]/command-item:hidden group-data-[checked=true]/command-item:opacity-100"
          })
        )
    )

/** A keyboard shortcut at the end of an item. Only text: the menu doesn't listen for it. */
export const CommandShortcut = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.span.class(cn("text-muted-foreground group-data-selected/command-item:text-foreground ml-auto text-xs tracking-widest", options.class)).attr("data-slot", "command-shortcut")

/**
 * The command menu in a `Dialog`, as shadcn/ui's `CommandDialog`: draw it in
 * a `Dialog`'s `view` and chain a `Command` on it.
 * `CommandDialog(h, dialog).children(Command(h, { ... }))`
 */
export const CommandDialog = <Msg>(
  h: Html.H<Msg>,
  dialog: DialogParts,
  options: ClassOption & { readonly title?: string | undefined; readonly description?: string | undefined } = {}
) =>
  DialogContent(h, dialog, {
    class: cn("rounded-xl! top-[22%] translate-y-0 overflow-hidden p-0 sm:max-w-lg", options.class),
    showCloseButton: false
  }).children(
    DialogHeader(h, { class: "sr-only" }).children(
      DialogTitle(h, dialog).children(options.title ?? "Command Palette"),
      DialogDescription(h, dialog).children(options.description ?? "Search for a command to run...")
    )
  )
