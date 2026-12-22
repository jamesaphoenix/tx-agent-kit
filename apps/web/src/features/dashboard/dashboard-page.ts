import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { QueryView } from "@/components/shared/query-view";
import { PageHeader, SectionCard, StatCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { BillingQuery } from "@/features/billing/queries";
import { CreditsLedgerQuery, CreditsQuery } from "@/features/credits/queries";
import {
  BootstrapOrganizationCommand,
  MembersQuery,
} from "@/features/organization/queries";
import { formatErrorMessage } from "@/lib/errors";
import { Icon } from "@/lib/icon";
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  BlocksIcon,
  CheckIcon,
  CircleIcon,
  CreditCardIcon,
  PieChartIcon,
  PlusIcon,
  TerminalIcon,
  UserIcon,
} from "@/lib/icons";
import { AppNavigation, AppRoute } from "@/lib/routes";

const DashboardMessage = UiSchema.TaggedEnum({
  ClickedBootstrap: {},
  Bootstrapped: {},
  BootstrapFailed: { message: Schema.String },
  ClickedNavigate: {
    target: Schema.Literals(["billing", "credits", "members", "cli", "workspaces"]),
  },
});

export const DashboardPage = Html.component({
  name: "DashboardPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    workspaceName: Schema.String,
    admin: Schema.Boolean,
  }),
  model: Schema.Struct({
    bootstrapping: Schema.Boolean,
  }),
  message: DashboardMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    credits: {
      query: CreditsQuery,
      args: ({ props }) => ({ tenantId: props.tenantId }),
    },
    subscription: {
      query: BillingQuery,
      args: ({ props }) => ({ tenantId: props.tenantId }),
    },
    ledger: {
      query: CreditsLedgerQuery,
      args: ({ props }) => ({
        params: { tenantId: props.tenantId },
        query: { limit: 6 },
      }),
    },
    members: {
      query: MembersQuery,
      args: ({ props }) => ({
        params: { tenantId: props.tenantId },
        query: { limit: 5, includeTotal: true },
      }),
    },
  },
}).make({
  init: () => ({ bootstrapping: false }),
  head: ({ props }) => [Head.title(`${props.workspaceName} | Dashboard`)],
  update: ($, message) =>
    DashboardMessage.match(message, {
      ClickedBootstrap: () =>
        $.evolve({ bootstrapping: true }).run(
          BootstrapOrganizationCommand.make({
            params: { tenantId: $.props.tenantId },
          }).pipe(
            Command.match({
              onSuccess: () => DashboardMessage.Bootstrapped(),
              onFailure: (err) =>
                DashboardMessage.BootstrapFailed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        ),
      Bootstrapped: () =>
        $.send(
          ToastProvider,
          toast.success({
            id: "org-bootstrapped",
            title: "Organization initialized.",
          }),
        ).evolve({ bootstrapping: false }),
      BootstrapFailed: ({ message: description }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "org-bootstrap-error",
            title: "Initialization failed",
            description,
          }),
        ).evolve({ bootstrapping: false }),
      ClickedNavigate: ({ target }) => {
        const nav =
          target === "billing"
            ? AppNavigation.Billing.push()
            : target === "credits"
              ? AppNavigation.Credits.push()
              : target === "members"
                ? AppNavigation.SettingsMembers.push()
                : target === "cli"
                  ? AppNavigation.SettingsCli.push()
                  : AppNavigation.SettingsWorkspaces.push();
        return $.run(nav.pipe(Command.asNoop));
      },
    }),
  view: (h, model) => {
    const balance =
      h.queries.credits._tag === "Success"
        ? h.queries.credits.value.balance.toLocaleString()
        : h.queries.credits._tag === "Initial"
          ? "..."
          : "Unavailable";

    const subscriptionStatus =
      h.queries.subscription._tag === "Success"
        ? (h.queries.subscription.value[0]?.status ?? "Free")
        : h.queries.subscription._tag === "Initial"
          ? "..."
          : "Unavailable";

    const memberCount =
      h.queries.members._tag === "Success" ? (h.queries.members.value.total ?? 0) : 0;

    return h.div
      .class("grid min-h-full xl:grid-cols-[minmax(0,1fr)_280px]")
      .attr("data-workspace-dashboard", "true")
      .children(
        h.section
          .class("min-w-0 space-y-6 px-5 pb-8 md:px-7")
          .children(
            PageHeader(h, {
              eyebrow: "Workspace overview",
              title: h.props.workspaceName,
              description: "Your team, credits and recent activity.",
              actions: h.props.admin
                ? h.a
                    .class(buttonVariants({ size: "sm" }))
                    .attr("href", AppRoute.SettingsMembers.href())
                    .on(
                      "click",
                      DashboardMessage.ClickedNavigate({ target: "members" }),
                      { preventDefault: true },
                    )
                    .children(
                      Icon(h, PlusIcon, { class: "size-3.5" }),
                      "Invite member",
                    )
                : undefined,
            }),
            h.queries.credits._tag === "Failure" && h.props.admin
              ? Button(h, {
                  size: "sm",
                  props: { disabled: model.bootstrapping },
                  onPress: DashboardMessage.ClickedBootstrap(),
                }).children(
                  model.bootstrapping
                    ? "Initializing..."
                    : "Initialize organization",
                )
              : undefined,
            h.div.class("grid gap-3 sm:grid-cols-3").children(
              StatCard(h, {
                label: "Available credits",
                value: balance,
                detail: "Organization balance",
                icon: PieChartIcon,
                href: AppRoute.Credits.href(),
                onNavigate: DashboardMessage.ClickedNavigate({
                  target: "credits",
                }),
              }),
              StatCard(h, {
                label: "Subscription",
                value: subscriptionStatus,
                detail: "Current billing status",
                icon: CreditCardIcon,
                href: AppRoute.Billing.href(),
                onNavigate: DashboardMessage.ClickedNavigate({
                  target: "billing",
                }),
              }),
              StatCard(h, {
                label: "Team members",
                value: String(memberCount),
                detail: "Assigned to this organization",
                icon: UserIcon,
                href: AppRoute.SettingsMembers.href(),
                onNavigate: DashboardMessage.ClickedNavigate({
                  target: "members",
                }),
              }),
            ),
            SectionCard(
              h,
              {
                title: "Recent credit activity",
                action: h.a
                  .class(
                    "inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline",
                  )
                  .attr("href", AppRoute.Credits.href())
                  .on(
                    "click",
                    DashboardMessage.ClickedNavigate({ target: "credits" }),
                    { preventDefault: true },
                  )
                  .children(
                    "View credits",
                    Icon(h, ArrowRightIcon, { class: "size-3" }),
                  ),
              },
              QueryView(h, h.queries.ledger, {
                isEmpty: ({ items }) => items.length === 0,
                emptyTitle: "No credit activity yet",
                emptyDescription:
                  "Credit purchases and usage will appear here as you start working.",
                render: ({ items }) =>
                  h.ul.class("divide-y divide-border").children(
                    items.map((entry) =>
                      h.li
                        .key(entry.id)
                        .class("flex items-center justify-between gap-3 py-3")
                        .children(
                          h.div.children(
                            h.p
                              .class("text-sm font-medium capitalize")
                              .children(entry.kind.replaceAll("_", " ")),
                            h.p
                              .class("text-xs text-muted-foreground")
                              .children(
                                new Date(entry.createdAt).toLocaleDateString(),
                              ),
                          ),
                          h.span
                            .class("font-mono text-sm tabular-nums")
                            .children(
                              `${entry.amount > 0 ? "+" : ""}${entry.amount.toLocaleString()}`,
                            ),
                        ),
                    ),
                  ),
              }),
            ),
            SectionCard(
              h,
              {
                title: "Workspace access",
                action: h.a
                  .class(
                    "inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline",
                  )
                  .attr("href", AppRoute.SettingsMembers.href())
                  .on(
                    "click",
                    DashboardMessage.ClickedNavigate({ target: "members" }),
                    { preventDefault: true },
                  )
                  .children(
                    "Manage",
                    Icon(h, ArrowRightIcon, { class: "size-3" }),
                  ),
              },
              QueryView(h, h.queries.members, {
                isEmpty: ({ items }) => items.length === 0,
                emptyTitle: "No members assigned yet",
                emptyDescription:
                  "Organization owners and admins already have access. Invite teammates from member settings.",
                render: ({ items }) =>
                  h.ul.class("divide-y divide-border").children(
                    items.map((member) =>
                      h.li
                        .key(member.id)
                        .class("flex items-center justify-between gap-3 py-3")
                        .children(
                          h.div.class("min-w-0").children(
                            h.p
                              .class("truncate text-sm font-medium")
                              .children(member.name),
                            h.p
                              .class("truncate text-xs text-muted-foreground")
                              .children(member.email),
                          ),
                          Badge(h, {
                            variant: "secondary",
                            class: "capitalize",
                          }).children(member.role),
                        ),
                    ),
                  ),
              }),
            ),
          ),

        // Contextual right panel (stacks beneath main content below xl)
        h.aside
          .attr("aria-label", "Workspace details")
          .class(
            "space-y-6 border-t border-border bg-background p-5 xl:border-l xl:border-t-0",
          )
          .children(
            h.div.children(
              h.p
                .class(
                  "text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground",
                )
                .children("Workspace details"),
              h.div.class("mt-4 flex items-center gap-3").children(
                h.span
                  .class(
                    "flex size-9 items-center justify-center rounded-lg border border-border bg-muted/40",
                  )
                  .children(Icon(h, BlocksIcon, { class: "size-4 text-primary" })),
                h.div.class("min-w-0").children(
                  h.p
                    .class("truncate text-sm font-semibold")
                    .children(h.props.workspaceName),
                  h.p
                    .class("text-xs text-muted-foreground")
                    .children(
                      `${memberCount} ${memberCount === 1 ? "member" : "members"}`,
                    ),
                ),
              ),
            ),
            Card(h, { class: "gap-0 p-4" }).children(
              h.h2.class("text-sm font-semibold").children("Workspace setup"),
              h.p
                .class("mt-1 text-xs leading-5 text-muted-foreground")
                .children("A few essentials for your team."),
              h.ul.class("mt-4 space-y-3 text-xs").children(
                h.li.class("flex items-center gap-2.5").children(
                  Icon(h, CheckIcon, { class: "size-4 text-primary" }),
                  "Create a workspace",
                ),
                h.li.children(
                  h.a
                    .class("flex items-center gap-2.5 hover:text-primary")
                    .attr("href", AppRoute.SettingsMembers.href())
                    .on(
                      "click",
                      DashboardMessage.ClickedNavigate({ target: "members" }),
                      { preventDefault: true },
                    )
                    .children(
                      Icon(h, memberCount > 1 ? CheckIcon : CircleIcon, {
                        class: "size-4 text-muted-foreground",
                      }),
                      "Assign your team",
                      Icon(h, ArrowUpRightIcon, { class: "ml-auto size-3" }),
                    ),
                ),
                h.li.children(
                  h.a
                    .class("flex items-center gap-2.5 hover:text-primary")
                    .attr("href", AppRoute.SettingsCli.href())
                    .on(
                      "click",
                      DashboardMessage.ClickedNavigate({ target: "cli" }),
                      { preventDefault: true },
                    )
                    .children(
                      Icon(h, TerminalIcon, {
                        class: "size-4 text-muted-foreground",
                      }),
                      "Connect the CLI",
                      Icon(h, ArrowUpRightIcon, { class: "ml-auto size-3" }),
                    ),
                ),
              ),
            ),
            h.section.children(
              h.h2
                .class("text-sm font-semibold")
                .children("Work from your terminal"),
              h.p
                .class("mt-2 text-xs leading-5 text-muted-foreground")
                .children(
                  "Use the same workspace from the app or the command line.",
                ),
              h.div
                .class(
                  "mt-3 overflow-x-auto rounded-md border border-border bg-muted/40 px-3 py-2.5 font-mono text-[11px]",
                )
                .children("pnpm cli workspace list"),
              h.a
                .class(
                  "mt-3 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline",
                )
                .attr("href", AppRoute.SettingsCli.href())
                .on(
                  "click",
                  DashboardMessage.ClickedNavigate({ target: "cli" }),
                  { preventDefault: true },
                )
                .children(
                  "CLI & MCP settings",
                  Icon(h, ArrowRightIcon, { class: "size-3" }),
                ),
            ),
          ),
      );
  },
});
