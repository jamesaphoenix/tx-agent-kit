import { Schema } from "effect";
import { Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { QueryView } from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { buttonVariants } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AppRoute } from "@/lib/routes";
import { AdminOrganizationsQuery } from "./queries";

export const AdminPage = Html.component({
  name: "AdminPage",
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: {
    organizations: { query: AdminOrganizationsQuery, args: () => ({}) },
  },
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title("Product administration")],
  view: (h) =>
    h.section.class("space-y-6 px-5 pb-8 md:px-7").children(
      PageHeader(h, {
        eyebrow: "System administration",
        title: "Product administration",
        description: "Cross-tenant organization overview for system administrators.",
        actions: h.a
          .class(buttonVariants({ variant: "secondary", size: "sm" }))
          .attr("href", AppRoute.AdminFeedback.href())
          .children("Open Feedback Hub"),
      }),
      SectionCard(
        h,
        {
          title: "Organizations",
          description: "All organizations registered on this deployment.",
        },
        QueryView(h, h.queries.organizations, {
          isEmpty: (rows) => rows.length === 0,
          emptyTitle: "No organizations found",
          render: (rows) =>
            Table(h).children(
              TableHeader(h).children(
                TableRow(h).children(
                  TableHead(h).children("Name"),
                  TableHead(h).children("Slug"),
                  TableHead(h).children("Created"),
                ),
              ),
              TableBody(h).children(
                rows.map((org) =>
                  TableRow(h)
                    .key(org.id)
                    .children(
                      TableCell(h, { class: "font-medium" }).children(org.name),
                      TableCell(h, { class: "font-mono text-xs" }).children(
                        org.slug,
                      ),
                      TableCell(h).children(
                        new Date(org.createdAt).toLocaleDateString(),
                      ),
                    ),
                ),
              ),
            ),
        }),
      ),
    ),
});
