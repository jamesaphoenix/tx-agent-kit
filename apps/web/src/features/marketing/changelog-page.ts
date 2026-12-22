import { project } from "@tx-agent-kit/config";
import { Schema } from "effect";
import { Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { PublicShell } from "@/components/shared/public-shell";
import { Badge } from "@/components/ui/badge";
import { Icon } from "@/lib/icon";
import { CheckIcon } from "@/lib/icons";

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
