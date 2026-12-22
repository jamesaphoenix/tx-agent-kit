import { Schema } from "effect";
import { Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ListView } from "@/components/shared/query-view";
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

const AdminMessage = UiSchema.TaggedEnum({
  ChangedPage: { cursor: Schema.String },
});

export const AdminPage = Html.component({
  name: "AdminPage",
  model: Schema.Struct({ cursor: Schema.optional(Schema.String) }),
  message: AdminMessage,
  queries: {
    organizations: {
      query: AdminOrganizationsQuery,
      args: ({ model }) => ({ query: { cursor: model.cursor } }),
    },
  },
}).make({
  init: () => ({}),
  update: ($, message) =>
    AdminMessage.match(message, {
      ChangedPage: ({ cursor }) => $.evolve({ cursor }),
    }),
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
        ListView(h, h.queries.organizations, {
          emptyTitle: "No organizations found",
          onPage: (cursor) => AdminMessage.ChangedPage({ cursor }),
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
