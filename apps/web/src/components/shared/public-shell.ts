import { project } from "@tx-agent-kit/config";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Icon, type IconData } from "@/lib/icon";
import { ArrowLeftIcon, ArrowUpRightIcon, BlocksIcon } from "@/lib/icons";
import { AppRoute, type AppRouteValue } from "@/lib/routes";
import { cn } from "@/lib/utils";

export function Brand<Msg>(h: Html.H<Msg>) {
  return h.a
    .class("inline-flex items-center gap-2.5 text-sm font-semibold tracking-tight")
    .attr("href", AppRoute.Home.href())
    .children(
      h.span
        .class(
          "flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground",
        )
        .children(Icon(h, BlocksIcon, { class: "size-4" })),
      project.name,
    );
}

export function PublicShell<Msg, R = never>(
  h: Html.H<Msg>,
  options: {
    readonly onNavigate?: ((route: AppRouteValue) => Msg) | undefined;
  },
  ...children: ReadonlyArray<View.Content<Msg, R> | undefined>
) {
  const navLink = (href: string, label: string, route: AppRouteValue, cls?: string) => {
    const a = h.a
      .class(cn("text-muted-foreground hover:text-foreground", cls))
      .attr("href", href)
      .children(label);
    return options.onNavigate
      ? a.on("click", options.onNavigate(route), { preventDefault: true })
      : a;
  };

  return h.div.class("flex min-h-svh flex-col bg-background").children(
    h.header
      .class("mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-6")
      .children(
        Brand(h),
        h.nav
          .class("flex items-center gap-6 text-sm")
          .attr("aria-label", "Public navigation")
          .children(
            navLink(AppRoute.Roadmap.href(), "Roadmap", AppRoute.Roadmap(), "hidden sm:block"),
            navLink(AppRoute.PublicFeedback.href(), "Feedback", AppRoute.PublicFeedback(), "hidden sm:block"),
            navLink(AppRoute.Blog.href(), "Blog", AppRoute.Blog(), "hidden sm:block"),
            h.a
              .class(buttonVariants({ variant: "secondary", size: "default" }))
              .attr("href", AppRoute.Dashboard.href())
              .children("Open app", Icon(h, ArrowUpRightIcon, { class: "size-3.5" })),
          ),
      ),
    h.div.class("flex-1").children(...children),
    h.footer
      .class(
        "mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-4 border-t border-border px-6 py-8 text-xs text-muted-foreground",
      )
      .children(
        h.span.children(`© ${new Date().getFullYear()} ${project.name}`),
        h.div.class("flex gap-4").children(
          navLink(AppRoute.Privacy.href(), "Privacy", AppRoute.Privacy()),
          navLink(AppRoute.Terms.href(), "Terms", AppRoute.Terms()),
          navLink(AppRoute.Changelog.href(), "Changelog", AppRoute.Changelog()),
        ),
        h.a
          .class("hover:text-foreground")
          .attr("href", `mailto:${project.supportEmail}`)
          .children("Contact support"),
      ),
  );
}

export function AuthLayout<Msg, R = never>(
  h: Html.H<Msg>,
  options: {
    readonly title: string;
    readonly description: string;
    readonly icon?: IconData | undefined;
    readonly backHref?: string | undefined;
    readonly backLabel?: string | undefined;
    readonly footer?: View.Content<Msg, R> | undefined;
  },
  ...children: ReadonlyArray<View.Content<Msg, R>>
) {
  return h.div.class("auth-backdrop flex min-h-dvh flex-col").children(
    h.header.class("px-6 py-4 sm:px-8").children(Brand(h)),
    h.main
      .class("flex flex-1 items-center justify-center px-5 py-2")
      .children(
        h.div.class("w-full max-w-[420px]").children(
          Card(h, {
            class:
              "gap-0 rounded-2xl border-border/80 bg-card/95 p-6 shadow-[0_24px_60px_-24px_rgb(0_0_0/0.12)] backdrop-blur-sm sm:p-7 dark:shadow-[0_24px_60px_-24px_rgb(0_0_0/0.65)]",
          })
            .attr("aria-labelledby", "auth-heading")
            .children(
              h.div.class("relative flex items-center justify-center pb-3").children(
                h.a
                  .class(
                    "absolute left-0 inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground",
                  )
                  .attr("href", options.backHref ?? AppRoute.Home.href())
                  .children(
                    Icon(h, ArrowLeftIcon, { class: "size-3.5" }),
                    options.backLabel ?? "Back",
                  ),
                h.span
                  .class(
                    "flex size-10 items-center justify-center rounded-xl border border-border bg-muted/70 text-foreground shadow-xs",
                  )
                  .children(
                    Icon(h, options.icon ?? BlocksIcon, { class: "size-4" }),
                  ),
              ),
              CardHeader(h, { class: "px-0 pb-4 text-center" }).children(
                CardTitle(h).children(
                  h.h1
                    .attrs({ id: "auth-heading" })
                    .class("text-xl font-semibold tracking-tight sm:text-2xl")
                    .children(options.title),
                ),
                CardDescription(h, { class: "mt-1 text-sm" }).children(
                  options.description,
                ),
              ),
              CardContent(h, { class: "px-0" }).children(...children),
              options.footer !== undefined
                ? h.div
                    .class(
                      "mt-4 border-t border-border/70 pt-3.5 text-center text-sm text-muted-foreground",
                    )
                    .children(options.footer)
                : undefined,
              h.p
                .class(
                  "mt-2.5 text-center text-xs leading-5 text-muted-foreground/85",
                )
                .children(
                  "By continuing, you agree to our ",
                  h.a
                    .class("underline underline-offset-4 hover:text-foreground")
                    .attr("href", AppRoute.Terms.href())
                    .children("Terms"),
                  " and ",
                  h.a
                    .class("underline underline-offset-4 hover:text-foreground")
                    .attr("href", AppRoute.Privacy.href())
                    .children("Privacy Policy"),
                  ".",
                ),
            ),
        ),
      ),
    h.footer
      .class("px-6 py-3 text-center text-xs text-muted-foreground")
      .children(
        h.a
          .class("hover:text-foreground")
          .attr("href", AppRoute.Privacy.href())
          .children("Privacy"),
        h.span.class("mx-3").children("·"),
        h.a
          .class("hover:text-foreground")
          .attr("href", AppRoute.Terms.href())
          .children("Terms"),
      ),
  );
}

export function SimpleAppFrame<Msg, R = never>(
  h: Html.H<Msg>,
  options: {
    readonly backHref?: string | undefined;
    readonly backLabel?: string | undefined;
  },
  ...children: ReadonlyArray<View.Content<Msg, R>>
) {
  return h.div.class("min-h-svh bg-muted/25").children(
    h.header.class("border-b border-border bg-background").children(
      h.div
        .class("mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-6")
        .children(
          Brand(h),
          h.a
            .class(buttonVariants({ variant: "ghost" }))
            .attr("href", options.backHref ?? AppRoute.Dashboard.href())
            .children(
              Icon(h, ArrowLeftIcon, { class: "size-4" }),
              options.backLabel ?? "Back to app",
            ),
        ),
    ),
    h.main.class("mx-auto max-w-4xl px-6 py-10 sm:py-12").children(...children),
  );
}
