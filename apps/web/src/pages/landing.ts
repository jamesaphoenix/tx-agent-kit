import { project } from "@tx-agent-kit/config";
import { Schema } from "effect";
import { Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { PublicShell } from "@/components/app/page-shell";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Icon } from "@/lib/icon";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  CircleIcon,
} from "@/lib/icons";
import { AppRoute } from "@/routes";

export const LandingPage = Html.component({
  name: "LandingPage",
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title(`${project.name} - Team workspaces`)],
  view: (h) =>
    PublicShell(
      h,
      {},
      h.main.class("mx-auto max-w-6xl px-6").children(
        h.section
          .class(
            "grid gap-12 pb-24 pt-16 lg:grid-cols-[1.05fr_1fr] lg:items-center lg:pt-24",
          )
          .children(
            h.div.children(
              h.span
                .class(
                  "inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground",
                )
                .children(
                  h.span.class("size-1.5 rounded-full bg-primary"),
                  "Team workspaces",
                ),
              h.h1
                .class(
                  "mt-7 text-5xl font-medium leading-[1.08] tracking-[-0.04em] sm:text-6xl",
                )
                .children(
                  "Manage your team ",
                  h.br,
                  "and ",
                  h.span.class("text-primary").children("workspaces."),
                ),
              h.p
                .class("mt-6 max-w-md text-base leading-7 text-muted-foreground")
                .children(
                  "Manage team access, track usage and billing, and keep your organization's workspaces together.",
                ),
              h.div.class("mt-8 flex flex-wrap gap-3").children(
                h.a
                  .class(buttonVariants({ variant: "default", size: "lg" }))
                  .attr("href", AppRoute.SignUp.href())
                  .children(
                    "Create an account",
                    Icon(h, ArrowRightIcon, { class: "size-4" }),
                  ),
                h.a
                  .class(buttonVariants({ variant: "outline", size: "lg" }))
                  .attr("href", AppRoute.Roadmap.href())
                  .children("View roadmap"),
              ),
              h.p
                .class("mt-5 text-xs text-muted-foreground")
                .children(
                  "Organization roles, workspace access and usage controls.",
                ),
            ),
            h.div
              .class(
                "rounded-2xl border border-border bg-card p-2 shadow-[0_20px_70px_-30px_#293f3350]",
              )
              .children(
                h.div
                  .class("flex items-center gap-1.5 border-b border-border px-4 py-3")
                  .children(
                    h.span.class("size-2 rounded-full bg-border"),
                    h.span.class("size-2 rounded-full bg-border"),
                    h.span.class("size-2 rounded-full bg-border"),
                    h.span
                      .class("ml-auto text-[10px] text-muted-foreground")
                      .children("WORKSPACE PREVIEW"),
                  ),
                h.div.class("p-5 sm:p-7").children(
                  h.div.class("flex items-center justify-between").children(
                    h.span
                      .class("text-sm text-muted-foreground")
                      .children("Example organization"),
                    h.span
                      .class("rounded-full bg-muted px-2 py-1 text-[10px] text-primary")
                      .children("PREVIEW"),
                  ),
                  h.h2
                    .class("mt-2 text-2xl font-medium tracking-tight")
                    .children("Workspace overview"),
                  h.div
                    .class("mt-6 rounded-xl border border-border bg-muted/40 p-5")
                    .children(
                      h.div
                        .class("flex justify-between text-xs text-muted-foreground")
                        .children(
                          h.span.children("Available credits"),
                          Icon(h, CircleIcon, { class: "size-3.5" }),
                        ),
                      h.div
                        .class("mt-2 text-3xl font-medium tracking-tight")
                        .children(
                          "1,000 ",
                          h.span
                            .class("text-sm font-normal text-muted-foreground")
                            .children("credits"),
                        ),
                      h.div.class("mt-5 h-1.5 rounded-full bg-border").children(
                        h.div.class("h-full w-3/4 rounded-full bg-primary"),
                      ),
                      h.p
                        .class("mt-3 text-[11px] text-muted-foreground")
                        .children("Example credit balance"),
                    ),
                  h.div
                    .class("mt-5 flex items-center justify-between")
                    .children(
                      h.span.class("text-sm font-medium").children("Workspace setup"),
                      h.span
                        .class("text-xs text-muted-foreground")
                        .children("Roadmap"),
                    ),
                  ...["Invite your team", "Create a workspace", "Review usage"].map(
                    (title, index) =>
                      h.div
                        .key(title)
                        .class(
                          "flex items-center gap-3 border-b border-border py-3 text-sm last:border-0",
                        )
                        .children(
                          h.span
                            .class(
                              "flex size-5 items-center justify-center rounded-md border border-border text-primary",
                            )
                            .children(
                              index === 0
                                ? Icon(h, CheckIcon, { class: "size-3" })
                                : h.span.class(
                                    "size-1 rounded-full bg-muted-foreground",
                                  ),
                            ),
                          title,
                          Icon(h, ArrowUpRightIcon, {
                            class: "ml-auto size-3.5 text-muted-foreground",
                          }),
                        ),
                  ),
                ),
              ),
          ),
        h.section
          .class("grid gap-8 border-t border-border py-14 sm:grid-cols-3")
          .children(
            ...[
              {
                num: "01",
                title: "Team access",
                desc: "Keep your organization, people, and settings together.",
              },
              {
                num: "02",
                title: "Usage and billing",
                desc: "Review your credit balance, transactions and spending limits.",
              },
              {
                num: "03",
                title: "Feedback and roadmap",
                desc: "Suggest ideas, vote, and follow what is being built.",
              },
            ].map(({ num, title, desc }) =>
              h.div.key(num).children(
                h.span.class("font-mono text-xs text-primary").children(`${num} /`),
                h.h3.class("mt-4 text-lg font-medium tracking-tight").children(title),
                h.p
                  .class("mt-2 max-w-xs text-sm leading-6 text-muted-foreground")
                  .children(desc),
              ),
            ),
          ),
      ),
    ),
});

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

export const PricingPage = Html.component({
  name: "PricingPage",
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title(`Pricing | ${project.name}`)],
  view: (h) =>
    PublicShell(
      h,
      {},
      h.main.class("mx-auto min-h-[70vh] max-w-5xl px-6 py-16").children(
        h.p
          .class(
            "text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground",
          )
          .children("Plans & billing"),
        h.h1.class("mt-2 text-4xl font-semibold tracking-tight").children("Pricing"),
        h.p
          .class("mt-3 max-w-2xl text-base leading-7 text-muted-foreground")
          .children(
            "Start with a free organization and add credit packs or subscriptions as your team grows. Live plan rates are configured inside your organization's billing page.",
          ),
        h.div.class("mt-10 grid gap-6 md:grid-cols-2").children(
          h.div
            .class("flex flex-col rounded-xl border border-border bg-card p-7")
            .children(
              h.div.class("flex items-center justify-between gap-2").children(
                h.h2
                  .class("text-lg font-semibold tracking-tight")
                  .children("Workspace starter"),
                Badge(h, { variant: "secondary" }).children("Default"),
              ),
              h.p
                .class("mt-2 text-sm leading-6 text-muted-foreground")
                .children(
                  "Everything needed to set up an organization, invite teammates, and operate from web, CLI, or MCP.",
                ),
              h.ul.class("mt-6 flex-1 space-y-3 text-sm").children(
                ...[
                  "Organizations, workspaces, and role-based access",
                  "Scoped API keys, CLI, and MCP access",
                  "Product feedback board and public roadmap",
                  "Audit outbox and email notification controls",
                ].map((feature) =>
                  h.li.key(feature).class("flex items-center gap-2.5").children(
                    Icon(h, CheckIcon, {
                      class: "size-4 shrink-0 text-primary",
                    }),
                    h.span.children(feature),
                  ),
                ),
              ),
              h.a
                .class(
                  buttonVariants({
                    variant: "outline",
                    className: "mt-8 w-full",
                  }),
                )
                .attr("href", AppRoute.SignUp.href())
                .children("Create an account"),
            ),
          h.div
            .class(
              "flex flex-col rounded-xl border border-primary/40 bg-card p-7",
            )
            .children(
              h.div.class("flex items-center justify-between gap-2").children(
                h.h2
                  .class("text-lg font-semibold tracking-tight")
                  .children("Subscriptions & credit packs"),
                Badge(h, { variant: "default" }).children("Usage-ready"),
              ),
              h.p
                .class("mt-2 text-sm leading-6 text-muted-foreground")
                .children(
                  "Metered credit ledgers, monthly spending caps, automatic recharge rules, and invoice history via Stripe.",
                ),
              h.ul.class("mt-6 flex-1 space-y-3 text-sm").children(
                ...[
                  "Append-only credit ledger with full audit trail",
                  "Configurable monthly spending limits per organization",
                  "Automatic low-balance recharge with safety caps",
                  "Metered native jobs with pre-work credit reservations",
                ].map((feature) =>
                  h.li.key(feature).class("flex items-center gap-2.5").children(
                    Icon(h, CheckIcon, {
                      class: "size-4 shrink-0 text-primary",
                    }),
                    h.span.children(feature),
                  ),
                ),
              ),
              h.a
                .class(
                  buttonVariants({
                    variant: "default",
                    className: "mt-8 w-full",
                  }),
                )
                .attr("href", AppRoute.Billing.href())
                .children("View plans"),
            ),
        ),
      ),
    ),
});

export const ChangelogPage = Html.component({
  name: "ChangelogPage",
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title(`Changelog | ${project.name}`)],
  view: (h) =>
    PublicShell(
      h,
      {},
      h.main.class("mx-auto min-h-[70vh] max-w-3xl px-6 py-16").children(
        h.p
          .class(
            "text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground",
          )
          .children("Release history"),
        h.h1.class("mt-2 text-4xl font-semibold tracking-tight").children("Changelog"),
        h.p
          .class("mt-3 text-base leading-7 text-muted-foreground")
          .children("Notable product milestones and platform updates."),
        h.div
          .class("mt-10 rounded-xl border border-border bg-card p-7")
          .children(
            h.div.class("flex flex-wrap items-center gap-2.5").children(
              Badge(h, { variant: "secondary" }).children("v0.1"),
              h.span
                .class("text-xs text-muted-foreground")
                .children("Initial release"),
            ),
            h.h2
              .class("mt-3 text-xl font-semibold tracking-tight")
              .children("A foundation for your team"),
            h.p
              .class("mt-2.5 text-sm leading-6 text-muted-foreground")
              .children(
                "Organizations, workspaces, shared feedback, metered native jobs, and a unified API, CLI, and MCP surface.",
              ),
            h.ul
              .class("mt-5 space-y-2.5 border-t border-border pt-5 text-sm text-muted-foreground")
              .children(
                ...[
                  "Multi-organization workbench with workspace switching and role-based member permissions.",
                  "Credit ledger, monthly spending caps, automatic recharge rules, and invoice history.",
                  "Command palette (Cmd+K), live operation catalog, and scoped API keys for CLI and MCP.",
                ].map((item) =>
                  h.li.key(item).class("flex items-start gap-2.5").children(
                    Icon(h, CheckIcon, {
                      class: "mt-0.5 size-4 shrink-0 text-primary",
                    }),
                    h.span.children(item),
                  ),
                ),
              ),
          ),
      ),
    ),
});

export const LegalPage = Html.component({
  name: "LegalPage",
  props: Schema.Struct({ privacy: Schema.Boolean }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: ({ props }) => [
    Head.title(`${props.privacy ? "Privacy" : "Terms"} | ${project.name}`),
  ],
  view: (h) =>
    PublicShell(
      h,
      {},
      h.main.class("mx-auto min-h-[70vh] max-w-3xl px-6 py-16").children(
        h.h1
          .class("text-4xl font-semibold tracking-tight")
          .children(h.props.privacy ? "Privacy" : "Terms"),
        h.p
          .class("mt-6 text-muted-foreground")
          .children(
            h.props.privacy
              ? "Your account information is used to provide the service, manage workspace access and send requested notifications."
              : "Use the service responsibly. Organization administrators manage member access and billing.",
          ),
        h.p
          .class("mt-4 text-muted-foreground")
          .children(
            "This starter contains example policy text. The operator must provide their policies and contact details before a public launch.",
          ),
        h.a
          .class("mt-6 block text-primary underline underline-offset-4")
          .attr("href", `mailto:${project.supportEmail}`)
          .children("Contact the operator"),
      ),
    ),
});

export const NotFoundPage = Html.component({
  name: "NotFoundPage",
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title(`Page not found | ${project.name}`)],
  view: (h) =>
    PublicShell(
      h,
      {},
      h.main.class("mx-auto min-h-[70vh] max-w-6xl px-6 py-16 space-y-4").children(
        h.h1.class("text-3xl font-semibold").children("Page not found"),
        h.a
          .class("text-sm text-primary underline underline-offset-4")
          .attr("href", AppRoute.Home.href())
          .children("Back home"),
      ),
    ),
});
