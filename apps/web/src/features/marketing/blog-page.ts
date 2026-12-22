import { project } from "@tx-agent-kit/config";
import { Schema } from "effect";
import { Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { PublicShell } from "@/components/shared/public-shell";
import { Icon } from "@/lib/icon";
import { ArrowLeftIcon, ArrowUpRightIcon } from "@/lib/icons";
import { AppRoute } from "@/lib/routes";

export const BlogPage = Html.component({
  name: "BlogPage",
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title(`Blog | ${project.name}`)],
  view: (h) =>
    PublicShell(
      h,
      {},
      h.main.class("mx-auto min-h-[70vh] max-w-6xl px-6 py-16").children(
        h.p
          .class(
            "text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground",
          )
          .children("Notes & guides"),
        h.h1.class("mt-2 text-4xl font-semibold tracking-tight").children("Blog"),
        h.p
          .class("mt-3 max-w-lg text-base leading-7 text-muted-foreground")
          .children("Product architecture notes, guides, and release write-ups."),
        h.div.class("mt-10 grid gap-6 md:grid-cols-2").children(
          h.a
            .class(
              "group flex flex-col rounded-xl border border-border bg-card p-7 transition-colors hover:border-primary/40 hover:bg-muted/20",
            )
            .attr("href", AppRoute.BlogArticle.href())
            .children(
              h.span
                .class("text-[11px] font-medium uppercase tracking-wider text-muted-foreground")
                .children("Guide · 3 min read"),
              h.h2
                .class("mt-3 text-xl font-semibold tracking-tight")
                .children("Organizations and workspaces"),
              h.p
                .class("mt-2.5 flex-1 text-sm leading-6 text-muted-foreground")
                .children(
                  "How organizations, workspaces, member roles, and usage limits fit together cleanly.",
                ),
              h.span
                .class("mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-primary")
                .children(
                  "Read article",
                  Icon(h, ArrowUpRightIcon, { class: "size-3.5" }),
                ),
            ),
        ),
      ),
    ),
});

export const BlogArticlePage = Html.component({
  name: "BlogArticlePage",
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title(`Organizations and workspaces | ${project.name}`)],
  view: (h) =>
    PublicShell(
      h,
      {},
      h.article.class("mx-auto min-h-[70vh] max-w-2xl px-6 py-16").children(
        h.a
          .class(
            "inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground",
          )
          .attr("href", AppRoute.Blog.href())
          .children(
            Icon(h, ArrowLeftIcon, { class: "size-3.5" }),
            "Back to blog",
          ),
        h.h1
          .class("mt-8 text-4xl font-medium tracking-tight")
          .children("Organizations and workspaces"),
        h.p
          .class("mt-6 leading-8 text-muted-foreground")
          .children(
            "An organization groups your team, billing and workspaces. Create an organization after signing up, then invite members and assign their roles.",
          ),
        h.p
          .class("mt-6 leading-8 text-muted-foreground")
          .children(
            "Workspaces group work within an organization. Owners and administrators manage workspace access. Members can use workspaces assigned to them.",
          ),
        h.p
          .class("mt-6 leading-8 text-muted-foreground")
          .children(
            "Manage credit usage and spending limits from the organization's billing page. Profile and password settings are shared across your organizations.",
          ),
      ),
    ),
});
