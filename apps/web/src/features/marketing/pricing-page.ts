import { project } from "@tx-agent-kit/config";
import { Schema } from "effect";
import { Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { PublicShell } from "@/components/shared/public-shell";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Icon } from "@/lib/icon";
import { CheckIcon } from "@/lib/icons";
import { AppRoute } from "@/lib/routes";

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
