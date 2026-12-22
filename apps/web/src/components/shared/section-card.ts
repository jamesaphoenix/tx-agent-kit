import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Icon, type IconData } from "@/lib/icon";
import { ArrowUpRightIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";

export interface SectionCardOptions<Msg, R = never> {
  readonly title: string;
  readonly description?: string | undefined;
  readonly action?: View.Content<Msg, R> | undefined;
  readonly footer?: View.Content<Msg, R> | undefined;
  readonly class?: string | undefined;
  readonly contentClass?: string | undefined;
  readonly size?: "default" | "sm" | undefined;
  readonly id?: string | undefined;
}

export function SectionCard<Msg, R = never>(
  h: Html.H<Msg>,
  options: SectionCardOptions<Msg, R>,
  ...content: ReadonlyArray<View.Content<Msg, R> | undefined>
) {
  const card = Card(h, {
    size: options.size,
    class: cn("gap-0 py-0", options.class),
  });
  const withId = options.id !== undefined ? card.attr("id", options.id) : card;
  return withId.children(
    CardHeader(h, { class: "border-b py-4" }).children(
      CardTitle(h).children(
        h.h2.class("text-sm font-semibold tracking-tight").children(options.title),
      ),
      options.description !== undefined
        ? CardDescription(h).children(options.description)
        : undefined,
      options.action !== undefined
        ? CardAction(h).children(options.action)
        : undefined,
    ),
    CardContent(h, { class: cn("py-5", options.contentClass) }).children(
      ...content,
    ),
    options.footer !== undefined
      ? CardFooter(h, { class: "justify-end gap-2" }).children(options.footer)
      : undefined,
  );
}

export interface PageHeaderOptions<Msg, R = never> {
  readonly title: string;
  readonly description?: string | undefined;
  readonly eyebrow?: string | undefined;
  readonly actions?: View.Content<Msg, R> | undefined;
}

export function PageHeader<Msg, R = never>(
  h: Html.H<Msg>,
  options: PageHeaderOptions<Msg, R>,
) {
  return h.div
    .class(
      "flex flex-wrap items-start justify-between gap-4 border-b border-border py-5",
    )
    .children(
      h.div.children(
        options.eyebrow !== undefined
          ? h.p
              .class(
                "mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground",
              )
              .children(options.eyebrow)
          : undefined,
        h.h1
          .class("text-2xl font-semibold tracking-tight")
          .children(options.title),
        options.description !== undefined
          ? h.p
              .class("mt-1.5 text-sm leading-6 text-muted-foreground")
              .children(options.description)
          : undefined,
      ),
      options.actions !== undefined
        ? h.div.class("flex flex-wrap items-center gap-2").children(options.actions)
        : undefined,
    );
}

export interface StatCardOptions<Msg> {
  readonly label: string;
  readonly value: string;
  readonly detail: string;
  readonly icon?: IconData | undefined;
  readonly href?: string | undefined;
  readonly onNavigate?: Msg | undefined;
}

export function StatCard<Msg>(h: Html.H<Msg>, options: StatCardOptions<Msg>) {
  const link =
    options.href !== undefined
      ? h.a
          .class(
            "absolute inset-0 rounded-xl focus-visible:outline-2 focus-visible:outline-ring",
          )
          .attrs({ href: options.href, "aria-label": options.label })
      : undefined;

  const clickable = options.href !== undefined;
  return Card(h, {
    size: "sm",
    class: cn(
      "relative gap-3",
      clickable && "transition-colors hover:bg-muted/30",
    ),
  }).children(
    CardHeader(h, { class: "min-h-8" }).children(
      CardDescription(h, { class: "text-xs" }).children(options.label),
      options.icon !== undefined
        ? CardAction(h).children(
            Icon(h, options.icon, { class: "size-4 text-muted-foreground" }),
          )
        : undefined,
    ),
    CardContent(h).children(
      h.p
        .class(
          "text-3xl font-semibold capitalize leading-none tracking-tight tabular-nums",
        )
        .children(options.value),
    ),
    CardContent(h, {
      class: "flex items-center justify-between gap-2 text-xs text-muted-foreground",
    }).children(
      h.span.children(options.detail),
      clickable ? Icon(h, ArrowUpRightIcon, { class: "size-3" }) : undefined,
    ),
    link !== undefined && options.onNavigate !== undefined
      ? link.on("click", options.onNavigate, { preventDefault: true })
      : link,
  );
}
