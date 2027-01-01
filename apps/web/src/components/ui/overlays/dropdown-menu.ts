import type { Component } from "effect/ui"
import type { Html } from "effect/ui/html"
import { type ContextMenuParts, Menu, type MenuTriggerOptions } from "effect/ui/kit"
import { Icon } from "@/lib/icon"
import { cn } from "@/lib/utils"
import { CheckIcon, ChevronRightIcon } from "@/lib/icons"

/**
 * The root: owns open state, focus, the keyboard, typeahead and placement.
 * Draw the parts below in its `view`. List every item in `items`, in the
 * order they're drawn; pass `sideOffset: 4` for shadcn/ui's gap.
 */
export { Menu as DropdownMenu }

/**
 * A submenu: another `DropdownMenu` drawn inside the parent's content, with
 * the parent's item value as `parentItem`. Draw it with
 * `DropdownMenuSubTrigger` and `DropdownMenuSubContent`.
 */
export { Menu as DropdownMenuSub }

export type DropdownMenuParts = Component.Headless.Parts<typeof Menu>

/**
 * The parts the content needs, which a context menu's parts have too, so
 * `context-menu.ts` and `menubar.ts` draw their content with these functions.
 */
export type MenuContentParts = Omit<ContextMenuParts, "trigger">

interface ClassOption {
  readonly class?: string | undefined
}

interface ItemOptions extends ClassOption {
  /** The item's value, as listed in the menu's `items`. */
  readonly value: string
  /** Pads the start to line up with checkbox and radio items. */
  readonly inset?: boolean | undefined
  /** Whether picking the item closes the menu. */
  readonly closeOnClick?: boolean | undefined
}

const positionerClass = "z-50 overflow-visible border-0 bg-transparent p-0 outline-none"

const flag = (on: boolean | undefined) => (on === true ? "" : undefined)

/**
 * A menu family's look: the classes of each part, and the prefix of its
 * `data-slot`s. Dropdown, context and menubar menus share their structure
 * but not their look, so each passes its own `cn-*` classes.
 */
export interface MenuLook {
  readonly slot: string
  readonly content: string
  readonly subContent: string
  readonly label: string
  readonly item: string
  readonly checkboxItem: string
  readonly radioItem: string
  readonly checkboxIndicator: string
  readonly radioIndicator: string
  readonly separator: string
  readonly shortcut: string
  readonly subTrigger: string
}

/** The content parts of a menu drawn in `look`. */
export const menuContent = (look: MenuLook) => ({
  /**
   * The menu's box, in the top layer and placed by the menu. It stays in the
   * page while closed, hidden. Chain the items on the result.
   */
  Content: <Msg>(h: Html.H<Msg>, menu: MenuContentParts, options: ClassOption = {}) =>
    menu
      .popup(h.div.class(cn(look.content, options.class)))
      .attr("data-slot", `${look.slot}-content`)
      .forward((popup) => menu.positioner(h.div.class(positionerClass)).children(popup)),

  /** Items that belong together. Name it with a label of the same `group`. */
  Group: <Msg>(h: Html.H<Msg>, menu: MenuContentParts, options: ClassOption & { readonly group: string }) =>
    menu.group({ element: h.div.class(options.class), group: options.group }).attr("data-slot", `${look.slot}-group`),

  /** A heading in the menu. With `group`, it names that group and goes inside it. */
  Label: <Msg>(
    h: Html.H<Msg>,
    menu: MenuContentParts,
    options: ClassOption & { readonly group?: string | undefined; readonly inset?: boolean | undefined } = {}
  ) => {
    const element = h.div.class(cn(look.label, options.class))
    return (options.group === undefined ? element : menu.groupLabel({ element, group: options.group }))
      .attr("data-slot", `${look.slot}-label`)
      .attr("data-inset", flag(options.inset))
  },

  /** An action. Picking it emits `Picked` with its `value` and closes the menu. */
  Item: <Msg>(h: Html.H<Msg>, menu: MenuContentParts, options: ItemOptions & { readonly variant?: "default" | "destructive" | undefined }) =>
    menu
      .item({ element: h.div.class(cn(look.item, options.class)), value: options.value, closeOnClick: options.closeOnClick })
      .attrs({ "data-slot": `${look.slot}-item`, "data-inset": flag(options.inset), "data-variant": options.variant ?? "default" }),

  /** An item that is a link: `LinkItem(h, menu, { value: "docs" }).attr("href", "/docs")`. */
  LinkItem: <Msg>(h: Html.H<Msg>, menu: MenuContentParts, options: ItemOptions & { readonly variant?: "default" | "destructive" | undefined }) =>
    menu
      .linkItem({ element: h.a.class(cn(look.item, options.class)), value: options.value, closeOnClick: options.closeOnClick })
      .attrs({ "data-slot": `${look.slot}-item`, "data-inset": flag(options.inset), "data-variant": options.variant ?? "default" }),

  /**
   * An item with a tick, checked while its entry in `items` has `checked: true`.
   * Picking it emits `Picked` with the new `checked`, and keeps the menu open.
   */
  CheckboxItem: <Msg>(h: Html.H<Msg>, menu: MenuContentParts, options: ItemOptions) =>
    menu
      .checkboxItem({ element: h.div.class(cn(look.checkboxItem, options.class)), value: options.value, closeOnClick: options.closeOnClick })
      .attrs({ "data-slot": `${look.slot}-checkbox-item`, "data-inset": flag(options.inset) })
      .children(
        h.span.class(look.checkboxIndicator).children(
          menu
            .checkboxItemIndicator({ element: h.span, value: options.value })
            ?.attr("data-slot", `${look.slot}-checkbox-item-indicator`)
            .children(Icon(h, CheckIcon))
        )
      ),

  /** The group around radio items. */
  RadioGroup: <Msg>(h: Html.H<Msg>, menu: MenuContentParts, options: ClassOption = {}) =>
    menu.radioGroup(h.div.class(options.class)).attr("data-slot", `${look.slot}-radio-group`),

  /**
   * A radio item, checked while its entry in `items` has `checked: true`.
   * Picking it emits `Picked` with its `value` and `checked: true`.
   */
  RadioItem: <Msg>(h: Html.H<Msg>, menu: MenuContentParts, options: ItemOptions) =>
    menu
      .radioItem({ element: h.div.class(cn(look.radioItem, options.class)), value: options.value, closeOnClick: options.closeOnClick })
      .attrs({ "data-slot": `${look.slot}-radio-item`, "data-inset": flag(options.inset) })
      .children(
        h.span.class(look.radioIndicator).children(
          menu
            .radioItemIndicator({ element: h.span, value: options.value })
            ?.attr("data-slot", `${look.slot}-radio-item-indicator`)
            .children(Icon(h, CheckIcon))
        )
      ),

  /** A line between items. */
  Separator: <Msg>(h: Html.H<Msg>, menu: MenuContentParts, options: ClassOption = {}) =>
    menu.separator(h.div.class(cn(look.separator, options.class))).attr("data-slot", `${look.slot}-separator`),

  /** A keyboard shortcut at the end of an item. It's only text: the menu doesn't listen for it. */
  Shortcut: <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
    h.span.class(cn(look.shortcut, options.class)).attr("data-slot", `${look.slot}-shortcut`),

  /**
   * The parent's item that opens a submenu, with a chevron after its children.
   * `SubTrigger(h, menu, submenu, { value: "invite" }).children("Invite users")`
   */
  SubTrigger: <Msg>(
    h: Html.H<Msg>,
    menu: MenuContentParts,
    submenu: Pick<DropdownMenuParts, "submenuTrigger">,
    options: ClassOption & { readonly value: string; readonly inset?: boolean | undefined }
  ) =>
    menu
      .item({ element: submenu.submenuTrigger(h.div.class(cn(look.subTrigger, options.class))), value: options.value })
      .attrs({ "data-slot": `${look.slot}-sub-trigger`, "data-inset": flag(options.inset) })
      .forward((trigger) => trigger.children(Icon(h, ChevronRightIcon, { class: "rtl:rotate-180 ml-auto" }))),

  /** The submenu's box, placed beside its trigger. */
  SubContent: <Msg>(h: Html.H<Msg>, submenu: MenuContentParts, options: ClassOption = {}) =>
    submenu
      .popup(h.div.class(cn(look.subContent, options.class)))
      .attr("data-slot", `${look.slot}-sub-content`)
      .forward((popup) => submenu.positioner(h.div.class(positionerClass)).children(popup))
})

/**
 * The button that opens the menu. To draw it as a `Button`, pass it as the
 * button's element: `Button(h, { variant: "outline", element: DropdownMenuTrigger(h, menu) })`.
 */
export const DropdownMenuTrigger = <Msg>(
  h: Html.H<Msg>,
  menu: DropdownMenuParts,
  options: ClassOption & MenuTriggerOptions = {}
) =>
  menu
    .trigger({
      element: h.button.class(options.class),
      disabled: options.disabled,
      openOnHover: options.openOnHover,
      delay: options.delay,
      closeDelay: options.closeDelay
    })
    .attr("data-slot", "dropdown-menu-trigger")

const dropdown = menuContent({
  slot: "dropdown-menu",
  content:
    "data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 data-closed:zoom-out-95 data-open:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 ring-foreground/10 bg-popover text-popover-foreground min-w-32 rounded-lg p-1 shadow-md ring-1 duration-100 data-[side=inline-start]:slide-in-from-right-2 data-[side=inline-end]:slide-in-from-left-2 z-50 max-h-(--available-height) w-(--anchor-width) origin-(--transform-origin) overflow-x-hidden overflow-y-auto outline-none data-closed:overflow-hidden",
  subContent:
    "data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 data-closed:zoom-out-95 data-open:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 ring-foreground/10 bg-popover text-popover-foreground min-w-32 rounded-lg p-1 shadow-md ring-1 duration-100 data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 data-closed:zoom-out-95 data-open:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 ring-foreground/10 bg-popover text-popover-foreground min-w-[96px] rounded-lg p-1 shadow-lg ring-1 duration-100 z-50 max-h-(--available-height) w-auto origin-(--transform-origin) overflow-x-hidden overflow-y-auto outline-none data-closed:overflow-hidden",
  label: "text-muted-foreground px-1.5 py-1 text-xs font-medium data-inset:pl-7",
  item: "focus:bg-accent focus:text-accent-foreground data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 dark:data-[variant=destructive]:focus:bg-destructive/20 data-[variant=destructive]:focus:text-destructive data-[variant=destructive]:*:[svg]:text-destructive not-data-[variant=destructive]:focus:**:text-accent-foreground gap-1.5 rounded-md px-1.5 py-1 text-sm data-inset:pl-7 [&_svg:not([class*='size-'])]:size-4 group/dropdown-menu-item relative flex cursor-default items-center outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  checkboxItem: "focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm data-inset:pl-7 [&_svg:not([class*='size-'])]:size-4 relative flex cursor-default items-center outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  radioItem: "focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm data-inset:pl-7 [&_svg:not([class*='size-'])]:size-4 relative flex cursor-default items-center outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  checkboxIndicator: "absolute right-2 flex items-center justify-center pointer-events-none",
  radioIndicator: "absolute right-2 flex items-center justify-center pointer-events-none",
  separator: "bg-border -mx-1 my-1 h-px",
  shortcut: "text-muted-foreground group-focus/dropdown-menu-item:text-accent-foreground ml-auto text-xs tracking-widest",
  subTrigger: "focus:bg-accent focus:text-accent-foreground data-open:bg-accent data-open:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground gap-1.5 rounded-md px-1.5 py-1 text-sm data-inset:pl-7 [&_svg:not([class*='size-'])]:size-4 flex cursor-default items-center outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-popup-open:bg-accent data-popup-open:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0"
})

/** The menu's box: `DropdownMenuContent(h, menu, { class: "w-56" }).children(...)`. */
export const DropdownMenuContent = dropdown.Content
export const DropdownMenuGroup = dropdown.Group
export const DropdownMenuLabel = dropdown.Label
/** An action: `DropdownMenuItem(h, menu, { value: "profile" }).children("Profile")`. */
export const DropdownMenuItem = dropdown.Item
export const DropdownMenuLinkItem = dropdown.LinkItem
export const DropdownMenuCheckboxItem = dropdown.CheckboxItem
export const DropdownMenuRadioGroup = dropdown.RadioGroup
export const DropdownMenuRadioItem = dropdown.RadioItem
export const DropdownMenuSeparator = dropdown.Separator
export const DropdownMenuShortcut = dropdown.Shortcut
export const DropdownMenuSubTrigger = dropdown.SubTrigger
export const DropdownMenuSubContent = dropdown.SubContent
