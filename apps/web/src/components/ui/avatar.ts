import type { Component, View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Avatar as AvatarPrimitive } from "effect/ui/kit"
import { cn } from "@/lib/utils"

type AvatarParts = Component.Headless.Parts<typeof AvatarPrimitive>

export type AvatarSize = "default" | "sm" | "lg"

interface ClassOption {
  readonly class?: string | undefined
}

/** The round frame, from the kit's parts. Use it inside `AvatarPrimitive`'s `view` for custom layouts. */
export const AvatarRoot = <Msg>(
  h: Html.H<Msg>,
  avatar: AvatarParts,
  options: ClassOption & { readonly size?: AvatarSize | undefined } = {}
) =>
  avatar
    .root(
      h.span.class(
        cn(
          "size-8 rounded-full after:rounded-full data-[size=lg]:size-10 data-[size=sm]:size-6 group/avatar relative flex shrink-0 select-none after:absolute after:inset-0 after:border after:border-border after:mix-blend-darken dark:after:mix-blend-lighten",
          options.class
        )
      )
    )
    .attrs({ "data-slot": "avatar", "data-size": options.size ?? "default" })

/** The picture, drawn once it has loaded, and `undefined` until then. Give it an `alt`. */
export const AvatarImage = <Msg>(h: Html.H<Msg>, avatar: AvatarParts, options: ClassOption = {}) =>
  avatar.image(h.img.class(cn("rounded-full aspect-square size-full object-cover", options.class)))?.attr("data-slot", "avatar-image")

/** What shows while the picture loads or if it fails, such as initials. `undefined` once the picture has loaded. */
export const AvatarFallback = <Msg>(h: Html.H<Msg>, avatar: AvatarParts, options: ClassOption = {}) =>
  avatar
    .fallback(
      h.span.class(
        cn(
          "bg-muted text-muted-foreground rounded-full flex size-full items-center justify-center text-sm group-data-[size=sm]/avatar:text-xs",
          options.class
        )
      )
    )
    ?.attr("data-slot", "avatar-fallback")

/**
 * A user's picture with a fallback, styled as shadcn/ui's. The kit loads the
 * image, and the fallback shows until it has loaded, or if it fails.
 *
 * `Avatar(h, { key: "shadcn", props: { src: "https://github.com/shadcn.png" }, alt: "@shadcn", fallback: "CN" })`
 */
export const Avatar = <Msg>(
  h: Html.H<Msg>,
  options: View.Child.Options<typeof AvatarPrimitive.props.Type, never, NoInfer<Msg>> & {
    /** The image's `alt` text. */
    readonly alt?: string | undefined
    /** The fallback's text, such as initials. */
    readonly fallback?: string | undefined
    readonly size?: AvatarSize | undefined
    readonly class?: string | undefined
    /** Classes for the image, such as `grayscale`. */
    readonly imageClass?: string | undefined
  }
) =>
  AvatarPrimitive(h, {
    key: options.key,
    props: options.props,
    onFailure: options.onFailure,
    view: (avatar) =>
      AvatarRoot(h, avatar, { size: options.size, class: options.class }).children(
        AvatarImage(h, avatar, { class: options.imageClass })?.attr("alt", options.alt ?? ""),
        AvatarFallback(h, avatar)?.children(options.fallback ?? "")
      )
  })

/** A status dot in the avatar's bottom right corner. Draw it inside `AvatarRoot`. */
export const AvatarBadge = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.span
    .class(
      cn(
        "bg-primary text-primary-foreground ring-background absolute right-0 bottom-0 z-10 inline-flex items-center justify-center rounded-full bg-blend-color ring-2 select-none",
        "group-data-[size=sm]/avatar:size-2 group-data-[size=sm]/avatar:[&>svg]:hidden",
        "group-data-[size=default]/avatar:size-2.5 group-data-[size=default]/avatar:[&>svg]:size-2",
        "group-data-[size=lg]/avatar:size-3 group-data-[size=lg]/avatar:[&>svg]:size-2",
        options.class
      )
    )
    .attr("data-slot", "avatar-badge")

/** Overlapping avatars: `AvatarGroup(h).children(Avatar(h, { key: "a", ... }), Avatar(h, { key: "b", ... }))`. */
export const AvatarGroup = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(
      cn(
        "group/avatar-group flex -space-x-2 *:data-[slot=avatar]:ring-2 *:data-[slot=avatar]:ring-background",
        options.class
      )
    )
    .attr("data-slot", "avatar-group")

/** The "+3" at the end of an `AvatarGroup`: `AvatarGroupCount(h).children("+3")`. */
export const AvatarGroupCount = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(
      cn(
        "bg-muted text-muted-foreground size-8 rounded-full text-sm group-has-data-[size=lg]/avatar-group:size-10 group-has-data-[size=sm]/avatar-group:size-6 [&>svg]:size-4 group-has-data-[size=lg]/avatar-group:[&>svg]:size-5 group-has-data-[size=sm]/avatar-group:[&>svg]:size-3 relative flex shrink-0 items-center justify-center ring-2 ring-background",
        options.class
      )
    )
    .attr("data-slot", "avatar-group-count")

export { AvatarPrimitive }
