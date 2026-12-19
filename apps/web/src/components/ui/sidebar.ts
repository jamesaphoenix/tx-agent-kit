import { Mount, UiSchema } from "effect/ui"
import type { Component } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { Icon } from "@/lib/icon"
import { PanelLeftIcon } from "@/lib/icons"
import { cn } from "@/lib/utils"
import { buttonVariants } from "@/components/ui/button"
import type { InputElement } from "effect/ui/kit"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"

/**
 * A composable, themeable and collapsible sidebar. `SidebarProvider` owns
 * whether it's open, toggles it with Cmd/Ctrl+B, and below the `md`
 * breakpoint shows it as a sheet over the page instead. Draw the layout in
 * its `view`:
 *
 * ```ts
 * SidebarProvider(h, {
 *   props: {},
 *   onEmit: { Changed: () => undefined },
 *   view: (sidebar) =>
 *     SidebarWrapper(h, sidebar).children(
 *       Sidebar(h, sidebar, { collapsible: "icon" }).children(
 *         SidebarHeader(h).children(...),
 *         SidebarContent(h).children(...),
 *         SidebarRail(h, sidebar)
 *       ),
 *       SidebarInset(h).children(SidebarTrigger(h, sidebar), ...)
 *     )
 * })
 * ```
 */

const SIDEBAR_COOKIE_NAME = "sidebar_state"
const SIDEBAR_COOKIE_MAX_AGE = 60 * 60 * 24 * 7
const SIDEBAR_WIDTH = "16rem"
const SIDEBAR_WIDTH_MOBILE = "18rem"
const SIDEBAR_WIDTH_ICON = "3rem"
const SIDEBAR_KEYBOARD_SHORTCUT = "b"
const MOBILE_QUERY = "(max-width: 767px)"

const SidebarMessage = UiSchema.TaggedEnum({
  ClickedToggle: {},
  PressedShortcut: {},
  ChangedViewport: { mobile: Schema.Boolean },
  DismissedMobile: {}
})

const SidebarEvents = UiSchema.TaggedEnum({
  /** The desktop sidebar opened or closed. */
  Changed: { open: Schema.Boolean }
})

type WatchedEvent =
  | { readonly _tag: "Shortcut" }
  | { readonly _tag: "Viewport"; readonly mobile: boolean }

/** Watches the window for the shortcut and the viewport for the mobile breakpoint. */
const WatchSidebar = Mount.makeStream("WatchSidebar", {}, (_node: HTMLElement) =>
  Stream.callback<WatchedEvent>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const media = window.matchMedia(MOBILE_QUERY)
        const onMedia = () => Queue.offerUnsafe(queue, { _tag: "Viewport", mobile: media.matches })
        const onKeyDown = (event: KeyboardEvent) => {
          if (event.key === SIDEBAR_KEYBOARD_SHORTCUT && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            Queue.offerUnsafe(queue, { _tag: "Shortcut" })
          }
        }
        media.addEventListener("change", onMedia)
        window.addEventListener("keydown", onKeyDown)
        onMedia()
        return () => {
          media.removeEventListener("change", onMedia)
          window.removeEventListener("keydown", onKeyDown)
        }
      }),
      (detach) => Effect.sync(detach)
    )
  ))

const saveState = (open: boolean) => {
  if (typeof document !== "undefined") {
    document.cookie = `${SIDEBAR_COOKIE_NAME}=${open}; path=/; max-age=${SIDEBAR_COOKIE_MAX_AGE}`
  }
}

export const SidebarProvider = Html.component({
  name: "SidebarProvider",
  props: Schema.Struct({
    /** Whether the sidebar starts open on desktop. `true` by default. */
    defaultOpen: Schema.optional(Schema.Boolean),
    /** Controls the desktop sidebar: pair it with `Changed`. */
    open: Schema.optional(Schema.Boolean)
  }),
  model: Schema.Struct({ open: Schema.Boolean, openMobile: Schema.Boolean, mobile: Schema.Boolean }),
  message: SidebarMessage,
  events: SidebarEvents
}).make({
  init: ({ props }) => ({ open: props.open ?? props.defaultOpen ?? true, openMobile: false, mobile: false }),
  update: ($, message) => {
    const toggle = () => {
      if ($.model.mobile) return $.evolve({ openMobile: !$.model.openMobile })
      const open = !($.props.open ?? $.model.open)
      saveState(open)
      return $.evolve({ open }).emit(SidebarEvents.Changed({ open }))
    }
    return SidebarMessage.match(message, {
      ClickedToggle: toggle,
      PressedShortcut: toggle,
      ChangedViewport: ({ mobile }) => $.evolve({ mobile, openMobile: mobile ? $.model.openMobile : false }),
      DismissedMobile: () => $.evolve({ openMobile: false })
    })
  },
  parts: (p, model) => {
    const open = p.props.open ?? model.open
    return {
      open,
      openMobile: model.openMobile,
      isMobile: model.mobile,
      state: open ? ("expanded" as const) : ("collapsed" as const),
      wrapper: p.part("div", (b) =>
        b.onMount(
          WatchSidebar().pipe(
            Mount.map((event) =>
              event._tag === "Shortcut" ? SidebarMessage.PressedShortcut() : SidebarMessage.ChangedViewport({ mobile: event.mobile })
            )
          )
        )),
      toggle: p.part("button", (b) =>
        b.attrs({ type: "button", "aria-expanded": (model.mobile ? model.openMobile : open) ? "true" : "false" }).on(
          "click",
          () => SidebarMessage.ClickedToggle()
        )),
      backdrop: p.part("div", (b) => b.attr("aria-hidden", "true").on("click", () => SidebarMessage.DismissedMobile())),
      sheet: p.part("div", (b) =>
        b.attrs({ role: "dialog", "aria-modal": "true", "aria-label": "Sidebar" }).on(
          "keydown",
          ({ key }) => (key === "Escape" ? SidebarMessage.DismissedMobile() : undefined)
        ))
    }
  }
})

export type SidebarParts = Component.Headless.Parts<typeof SidebarProvider>

interface ClassOption {
  readonly class?: string | undefined
}

/** The flex box around the sidebar and the page, which sets the sidebar's widths. */
export const SidebarWrapper = <Msg>(h: Html.H<Msg>, sidebar: SidebarParts, options: ClassOption = {}) =>
  sidebar
    .wrapper(
      h.div.class(cn("group/sidebar-wrapper has-data-[variant=inset]:bg-sidebar flex min-h-svh w-full", options.class))
    )
    .attr("data-slot", "sidebar-wrapper")
    .style({ "--sidebar-width": SIDEBAR_WIDTH, "--sidebar-width-icon": SIDEBAR_WIDTH_ICON })

export type SidebarSide = "left" | "right"
export type SidebarVariant = "sidebar" | "floating" | "inset"
export type SidebarCollapsible = "offcanvas" | "icon" | "none"

/**
 * The sidebar. `collapsible` is how it closes: sliding off the page, down to
 * its icons, or not at all. On mobile it opens as a sheet over the page.
 */
export const Sidebar = <Msg>(
  h: Html.H<Msg>,
  sidebar: SidebarParts,
  options: ClassOption & {
    readonly side?: SidebarSide | undefined
    readonly variant?: SidebarVariant | undefined
    readonly collapsible?: SidebarCollapsible | undefined
  } = {}
) => {
  const side = options.side ?? "left"
  const variant = options.variant ?? "sidebar"
  const collapsible = options.collapsible ?? "offcanvas"
  const inner = h.div.class("bg-sidebar group-data-[variant=floating]:ring-sidebar-border group-data-[variant=floating]:rounded-lg group-data-[variant=floating]:shadow-sm group-data-[variant=floating]:ring-1 flex size-full flex-col").attrs({ "data-sidebar": "sidebar", "data-slot": "sidebar-inner" })
  if (collapsible === "none") {
    return h.div
      .class(cn("bg-sidebar text-sidebar-foreground flex h-full w-(--sidebar-width) flex-col", options.class))
      .attr("data-slot", "sidebar")
  }
  if (sidebar.isMobile) {
    return h.div.attr("data-slot", "sidebar-mobile").forward((content) =>
      h.div.children(
        sidebar.openMobile
          ? sidebar.backdrop(h.div.class("data-open:animate-in data-open:fade-in-0 fixed inset-0 z-50 bg-black/10 supports-backdrop-filter:backdrop-blur-xs")).attr("data-open", "")
          : null,
        sidebar
          .sheet(
            h.div.class(
              cn(
                "bg-sidebar text-sidebar-foreground fixed inset-y-0 z-50 flex h-full w-(--sidebar-width) flex-col p-0 shadow-lg transition-transform duration-200 ease-in-out",
                side === "left" ? "left-0 border-r" : "right-0 border-l",
                sidebar.openMobile ? "translate-x-0" : side === "left" ? "-translate-x-full" : "translate-x-full",
                !sidebar.openMobile && "invisible"
              )
            )
          )
          .attrs({ "data-sidebar": "sidebar", "data-slot": "sidebar", "data-mobile": "true", "data-side": side })
          .style({ "--sidebar-width": SIDEBAR_WIDTH_MOBILE })
          .children(content.class("flex h-full w-full flex-col"))
      )
    )
  }
  return inner.forward((content) =>
    h.div
      .class("group peer text-sidebar-foreground hidden md:block")
      .attrs({
        "data-state": sidebar.state,
        "data-collapsible": sidebar.state === "collapsed" ? collapsible : "",
        "data-variant": variant,
        "data-side": side,
        "data-slot": "sidebar"
      })
      .children(
        h.div
          .class(
            cn(
              "transition-[width] duration-200 ease-linear relative w-(--sidebar-width) bg-transparent",
              "group-data-[collapsible=offcanvas]:w-0",
              "group-data-[side=right]:rotate-180",
              variant === "floating" || variant === "inset"
                ? "group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4)))]"
                : "group-data-[collapsible=icon]:w-(--sidebar-width-icon)"
            )
          )
          .attr("data-slot", "sidebar-gap"),
        h.div
          .class(
            cn(
              "fixed inset-y-0 z-10 hidden h-svh w-(--sidebar-width) transition-[left,right,width] duration-200 ease-linear data-[side=left]:left-0 data-[side=left]:group-data-[collapsible=offcanvas]:left-[calc(var(--sidebar-width)*-1)] data-[side=right]:right-0 data-[side=right]:group-data-[collapsible=offcanvas]:right-[calc(var(--sidebar-width)*-1)] md:flex",
              variant === "floating" || variant === "inset"
                ? "p-2 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4))+2px)]"
                : "group-data-[collapsible=icon]:w-(--sidebar-width-icon) group-data-[side=left]:border-r group-data-[side=right]:border-l",
              options.class
            )
          )
          .attrs({ "data-slot": "sidebar-container", "data-side": side })
          .children(content)
      )
  )
}

/** The button that opens and closes the sidebar. */
export const SidebarTrigger = <Msg>(h: Html.H<Msg>, sidebar: SidebarParts, options: ClassOption = {}) =>
  sidebar
    .toggle(h.button.class(cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "", options.class)))
    .attrs({ "data-sidebar": "trigger", "data-slot": "sidebar-trigger" })
    .children(Icon(h, PanelLeftIcon, { class: "rtl:rotate-180" }), h.span.class("sr-only").children("Toggle Sidebar"))

/** A thin strip along the sidebar's edge that toggles it when clicked. */
export const SidebarRail = <Msg>(h: Html.H<Msg>, sidebar: SidebarParts, options: ClassOption = {}) =>
  sidebar
    .toggle(
      h.button.class(
        cn(
          "hover:after:bg-sidebar-border absolute inset-y-0 z-20 hidden w-4 transition-all ease-linear group-data-[side=left]:-right-4 group-data-[side=right]:left-0 after:absolute after:inset-y-0 after:start-1/2 after:w-[2px] sm:flex ltr:-translate-x-1/2 rtl:-translate-x-1/2",
          "in-data-[side=left]:cursor-w-resize in-data-[side=right]:cursor-e-resize",
          "[[data-side=left][data-state=collapsed]_&]:cursor-e-resize [[data-side=right][data-state=collapsed]_&]:cursor-w-resize",
          "group-data-[collapsible=offcanvas]:translate-x-0 group-data-[collapsible=offcanvas]:after:left-full hover:group-data-[collapsible=offcanvas]:bg-sidebar",
          "[[data-side=left][data-collapsible=offcanvas]_&]:-right-2",
          "[[data-side=right][data-collapsible=offcanvas]_&]:-left-2",
          options.class
        )
      )
    )
    .attrs({ "data-sidebar": "rail", "data-slot": "sidebar-rail", "aria-label": "Toggle Sidebar", tabindex: "-1", title: "Toggle Sidebar" })

/** The page next to the sidebar. */
export const SidebarInset = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.main.class(cn("bg-background md:peer-data-[variant=inset]:m-2 md:peer-data-[variant=inset]:ml-0 md:peer-data-[variant=inset]:rounded-xl md:peer-data-[variant=inset]:shadow-sm md:peer-data-[variant=inset]:peer-data-[state=collapsed]:ml-2 relative flex w-full flex-1 flex-col", options.class)).attr("data-slot", "sidebar-inset")

/** A search input sized for the sidebar. */
export const SidebarInput = <Msg, R = never>(
  h: { readonly input: InputElement<Msg> },
  options: Parameters<typeof Input<Msg, R>>[1]
) =>
  Input<Msg, R>(h, { ...options, class: cn("bg-background h-8 w-full shadow-none", options.class) }).attrs({
    "data-slot": "sidebar-input",
    "data-sidebar": "input"
  })

export const SidebarHeader = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("gap-2 p-2 flex flex-col", options.class)).attrs({ "data-slot": "sidebar-header", "data-sidebar": "header" })

export const SidebarFooter = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("gap-2 p-2 flex flex-col", options.class)).attrs({ "data-slot": "sidebar-footer", "data-sidebar": "footer" })

export const SidebarSeparator = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  Separator(h, { class: cn("bg-sidebar-border mx-2 w-auto", options.class) }).attrs({
    "data-slot": "sidebar-separator",
    "data-sidebar": "separator"
  })

/** The scrolling middle of the sidebar, between header and footer. */
export const SidebarContent = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(
      cn(
        "no-scrollbar gap-0 flex min-h-0 flex-1 flex-col overflow-auto group-data-[collapsible=icon]:overflow-hidden",
        options.class
      )
    )
    .attrs({ "data-slot": "sidebar-content", "data-sidebar": "content" })

export const SidebarGroup = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("p-2 relative flex w-full min-w-0 flex-col", options.class)).attrs({
    "data-slot": "sidebar-group",
    "data-sidebar": "group"
  })

const groupLabelClass = "text-sidebar-foreground/70 ring-sidebar-ring h-8 rounded-md px-2 text-xs font-medium transition-[margin,opacity] duration-200 ease-linear group-data-[collapsible=icon]:-mt-8 group-data-[collapsible=icon]:opacity-0 focus-visible:ring-2 [&>svg]:size-4 flex shrink-0 items-center outline-hidden [&>svg]:shrink-0"

/** A group's heading. Pass `element` to draw it as another tag, such as a collapsible's trigger. */
export const SidebarGroupLabel = <Msg, E extends Html.Element<Msg, never, any, any, any> = Html.Element<Msg, never, any, HTMLDivElement, "div">>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly element?: E | undefined } = {}
) =>
  ((options.element ?? h.div) as E)
    .class(cn(groupLabelClass, options.class))
    .attrs({ "data-slot": "sidebar-group-label", "data-sidebar": "group-label" }) as E

/** A button at the end of a group's heading, such as "Add project". */
export const SidebarGroupAction = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.button
    .class(
      cn(
        "text-sidebar-foreground ring-sidebar-ring hover:bg-sidebar-accent hover:text-sidebar-accent-foreground absolute top-3.5 right-3 w-5 rounded-md p-0 focus-visible:ring-2 [&>svg]:size-4 flex aspect-square items-center justify-center outline-hidden transition-transform group-data-[collapsible=icon]:hidden after:absolute after:-inset-2 md:after:hidden [&>svg]:shrink-0",
        options.class
      )
    )
    .attrs({ type: "button", "data-slot": "sidebar-group-action", "data-sidebar": "group-action" })

export const SidebarGroupContent = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("text-sm w-full", options.class)).attrs({
    "data-slot": "sidebar-group-content",
    "data-sidebar": "group-content"
  })

export const SidebarMenu = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.ul.class(cn("gap-0 flex w-full min-w-0 flex-col", options.class)).attrs({
    "data-slot": "sidebar-menu",
    "data-sidebar": "menu"
  })

export const SidebarMenuItem = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.li.class(cn("group/menu-item relative", options.class)).attrs({ "data-slot": "sidebar-menu-item", "data-sidebar": "menu-item" })

export type SidebarMenuButtonVariant = "default" | "outline"
export type SidebarMenuButtonSize = "default" | "sm" | "lg"

const menuButtonVariant: Readonly<Record<SidebarMenuButtonVariant, string>> = {
  default: "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
  outline: "bg-background hover:bg-sidebar-accent hover:text-sidebar-accent-foreground shadow-[0_0_0_1px_var(--sidebar-border)] hover:shadow-[0_0_0_1px_var(--sidebar-accent)]"
}

const menuButtonSize: Readonly<Record<SidebarMenuButtonSize, string>> = {
  default: "h-8 text-sm",
  sm: "h-7 text-xs",
  lg: "h-12 text-sm group-data-[collapsible=icon]:p-0!"
}

export const sidebarMenuButtonVariants = (
  options: { readonly variant?: SidebarMenuButtonVariant | undefined; readonly size?: SidebarMenuButtonSize | undefined } = {}
) =>
  cn(
    "ring-sidebar-ring hover:bg-sidebar-accent hover:text-sidebar-accent-foreground active:bg-sidebar-accent active:text-sidebar-accent-foreground data-active:bg-sidebar-accent data-active:text-sidebar-accent-foreground data-open:hover:bg-sidebar-accent data-open:hover:text-sidebar-accent-foreground gap-2 rounded-md p-2 text-left text-sm transition-[width,height,padding] group-has-data-[sidebar=menu-action]/menu-item:pr-8 group-data-[collapsible=icon]:size-8! group-data-[collapsible=icon]:p-2! focus-visible:ring-2 data-active:font-medium peer/menu-button group/menu-button flex w-full items-center overflow-hidden outline-hidden disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0 [&>span:last-child]:truncate",
    menuButtonVariant[options.variant ?? "default"],
    menuButtonSize[options.size ?? "default"]
  )

const tooltipName = (text: string) => `--sidebar-tip-${text.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`

/**
 * An entry of the menu: a button by default, or the `element` you pass, such
 * as `h.a.attr("href", "#")`. `tooltip` names it beside the collapsed sidebar,
 * where only its icon shows.
 */
export const SidebarMenuButton = <Msg, E extends Html.Element<Msg, never, any, any, any> = Html.Element<Msg, never, any, HTMLButtonElement, "button">>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly element?: E | undefined
    readonly isActive?: boolean | undefined
    readonly variant?: SidebarMenuButtonVariant | undefined
    readonly size?: SidebarMenuButtonSize | undefined
    readonly tooltip?: string | undefined
  } = {}
) => {
  const element = (options.element ?? h.button.attr("type", "button")) as E
  const anchor = options.tooltip === undefined ? undefined : tooltipName(options.tooltip)
  const button = element
    .class(cn(sidebarMenuButtonVariants(options), options.class))
    .attrs({
      "data-slot": "sidebar-menu-button",
      "data-sidebar": "menu-button",
      "data-size": options.size ?? "default",
      "data-active": options.isActive === true ? "" : undefined
    }) as E
  if (options.tooltip === undefined) return button
  // The tooltip is anchored with CSS anchor positioning, so the sidebar's
  // overflow doesn't clip it; it shows only while the sidebar is collapsed.
  return (button.style({ anchorName: anchor } as Html.Style) as E).forward((drawn) =>
    h.div.class("contents").children(
      drawn,
      h.span
        .class(
          "data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs has-data-[slot=kbd]:pr-1.5 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm pointer-events-none invisible fixed z-50 w-fit bg-foreground text-background opacity-0 transition-opacity [position-area:right] ms-2 group-data-[collapsible=icon]:peer-hover/menu-button:visible group-data-[collapsible=icon]:peer-hover/menu-button:opacity-100 group-data-[collapsible=icon]:peer-focus-visible/menu-button:visible group-data-[collapsible=icon]:peer-focus-visible/menu-button:opacity-100"
        )
        .attrs({ role: "tooltip", "data-slot": "tooltip-content" })
        .style({ positionAnchor: anchor } as Html.Style)
        .children(options.tooltip)
    )
  )
}

/** A button at the end of a menu entry. `showOnHover` hides it until the entry is hovered. */
export const SidebarMenuAction = <Msg>(h: Html.H<Msg>, options: ClassOption & { readonly showOnHover?: boolean | undefined } = {}) =>
  h.button
    .class(
      cn(
        "text-sidebar-foreground ring-sidebar-ring hover:bg-sidebar-accent hover:text-sidebar-accent-foreground peer-hover/menu-button:text-sidebar-accent-foreground absolute top-1.5 right-1 aspect-square w-5 rounded-md p-0 peer-data-[size=default]/menu-button:top-1.5 peer-data-[size=lg]/menu-button:top-2.5 peer-data-[size=sm]/menu-button:top-1 focus-visible:ring-2 [&>svg]:size-4 flex items-center justify-center outline-hidden transition-transform group-data-[collapsible=icon]:hidden after:absolute after:-inset-2 md:after:hidden [&>svg]:shrink-0",
        options.showOnHover === true &&
          "group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 peer-data-active/menu-button:text-sidebar-accent-foreground aria-expanded:opacity-100 md:opacity-0",
        options.class
      )
    )
    .attrs({ type: "button", "data-slot": "sidebar-menu-action", "data-sidebar": "menu-action" })

/** A count at the end of a menu entry. */
export const SidebarMenuBadge = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(
      cn(
        "text-sidebar-foreground peer-hover/menu-button:text-sidebar-accent-foreground peer-data-active/menu-button:text-sidebar-accent-foreground pointer-events-none absolute right-1 flex h-5 min-w-5 rounded-md px-1 text-xs font-medium peer-data-[size=default]/menu-button:top-1.5 peer-data-[size=lg]/menu-button:top-2.5 peer-data-[size=sm]/menu-button:top-1 flex items-center justify-center tabular-nums select-none group-data-[collapsible=icon]:hidden",
        options.class
      )
    )
    .attrs({ "data-slot": "sidebar-menu-badge", "data-sidebar": "menu-badge" })

/**
 * A placeholder entry while the menu loads. `index` picks its width, so
 * the server and the browser draw the same one.
 */
export const SidebarMenuSkeleton = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly showIcon?: boolean | undefined; readonly index?: number | undefined } = {}
) =>
  h.div
    .class(cn("h-8 gap-2 rounded-md px-2 flex items-center", options.class))
    .attrs({ "data-slot": "sidebar-menu-skeleton", "data-sidebar": "menu-skeleton" })
    .children(
      options.showIcon === true
        ? Skeleton(h, { class: "size-4 rounded-md" }).attr("data-sidebar", "menu-skeleton-icon")
        : null,
      Skeleton(h, { class: "h-4 max-w-(--skeleton-width) flex-1" })
        .attr("data-sidebar", "menu-skeleton-text")
        .style({ "--skeleton-width": `${50 + (((options.index ?? 0) * 37) % 40)}%` })
    )

export const SidebarMenuSub = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.ul.class(cn("border-sidebar-border mx-3.5 translate-x-px gap-1 border-l px-2.5 py-0.5 group-data-[collapsible=icon]:hidden flex min-w-0 flex-col", options.class)).attrs({
    "data-slot": "sidebar-menu-sub",
    "data-sidebar": "menu-sub"
  })

export const SidebarMenuSubItem = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.li.class(cn("group/menu-sub-item relative", options.class)).attrs({
    "data-slot": "sidebar-menu-sub-item",
    "data-sidebar": "menu-sub-item"
  })

/** An entry of a submenu: a link by default. */
export const SidebarMenuSubButton = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly size?: "sm" | "md" | undefined; readonly isActive?: boolean | undefined } = {}
) =>
  h.a
    .class(
      cn(
        "text-sidebar-foreground ring-sidebar-ring hover:bg-sidebar-accent hover:text-sidebar-accent-foreground active:bg-sidebar-accent active:text-sidebar-accent-foreground [&>svg]:text-sidebar-accent-foreground data-active:bg-sidebar-accent data-active:text-sidebar-accent-foreground h-7 gap-2 rounded-md px-2 focus-visible:ring-2 data-[size=md]:text-sm data-[size=sm]:text-xs [&>svg]:size-4 flex min-w-0 -translate-x-px items-center overflow-hidden outline-hidden group-data-[collapsible=icon]:hidden disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&>span:last-child]:truncate [&>svg]:shrink-0",
        options.class
      )
    )
    .attrs({
      "data-slot": "sidebar-menu-sub-button",
      "data-sidebar": "menu-sub-button",
      "data-size": options.size ?? "md",
      "data-active": options.isActive === true ? "" : undefined
    })
