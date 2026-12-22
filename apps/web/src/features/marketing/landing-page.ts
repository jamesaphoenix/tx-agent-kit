import { project } from "@tx-agent-kit/config";
import { Schema } from "effect";
import { Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { PublicShell } from "@/components/shared/public-shell";
import { buttonVariants } from "@/components/ui/button";
import { Icon } from "@/lib/icon";
import { ArrowRightIcon, ArrowUpRightIcon, CheckIcon, CircleIcon } from "@/lib/icons";
import { AppRoute } from "@/lib/routes";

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
