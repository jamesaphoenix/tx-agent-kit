import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AdminGate } from "@/components/shared/admin-gate";
import {
  FilterSortToolbar,
  PaginationBar,
  QueryView,
} from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast, ToastProvider } from "@/components/ui/sonner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatErrorMessage } from "@/lib/errors";
import { AuditJobsListSpec, buildClientListPage } from "@/lib/list-query";
import { AuditQuery, DrainJobsCommand } from "./queries";

const AuditSortField = Schema.Literals(["createdAt", "type", "id"]);

const AuditMessage = UiSchema.TaggedEnum({
  UpdatedSearch: { value: Schema.String },
  UpdatedSortBy: { value: AuditSortField },
  ToggledSortOrder: {},
  ClickedNextPage: { cursor: Schema.String },
  ClickedPrevPage: { cursor: Schema.String },
  ClickedDrain: {},
  Drained: {},
  DrainFailed: { message: Schema.String },
});

const SORT_OPTIONS = [
  { value: "createdAt", label: "Sort: Created" },
  { value: "type", label: "Sort: Event type" },
  { value: "id", label: "Sort: ID" },
];

export const AuditPage = Html.component({
  name: "AuditPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    admin: Schema.Boolean,
    pageSize: Schema.optional(Schema.Number),
  }),
  model: Schema.Struct({
    search: Schema.String,
    sortBy: AuditSortField,
    sortOrder: Schema.Literals(["asc", "desc"]),
    cursor: Schema.NullOr(Schema.String),
    draining: Schema.Boolean,
  }),
  message: AuditMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    jobs: {
      query: AuditQuery,
      args: ({ props }) => (props.admin ? { tenantId: props.tenantId } : undefined),
    },
  },
}).make({
  init: () => ({
    search: "",
    sortBy: "createdAt" as const,
    sortOrder: "desc" as const,
    cursor: null,
    draining: false,
  }),
  head: () => [Head.title("Audit & outbox events")],
  update: ($, message) =>
    AuditMessage.match(message, {
      UpdatedSearch: ({ value }) => $.evolve({ search: value, cursor: null }),
      UpdatedSortBy: ({ value }) => $.evolve({ sortBy: value, cursor: null }),
      ToggledSortOrder: () =>
        $.evolve({
          sortOrder: $.model.sortOrder === "asc" ? "desc" : "asc",
          cursor: null,
        }),
      ClickedNextPage: ({ cursor }) => $.evolve({ cursor }),
      ClickedPrevPage: ({ cursor }) => $.evolve({ cursor }),
      ClickedDrain: () =>
        $.evolve({ draining: true }).run(
          DrainJobsCommand.make({
            params: { tenantId: $.props.tenantId },
          }).pipe(
            Command.match({
              onSuccess: () => AuditMessage.Drained(),
              onFailure: (err) =>
                AuditMessage.DrainFailed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      Drained: () =>
        $.send(
          ToastProvider,
          toast.success({
            id: "audit-drain",
            title: "Pending outbox jobs drained.",
          }),
        ).evolve({ draining: false }),
      DrainFailed: ({ message: description }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "audit-drain-error",
            title: "Drain failed",
            description,
          }),
        ).evolve({ draining: false }),
    }),
  view: (h, model) => {
    const limit = h.props.pageSize ?? 10;
    const searchParams = AuditJobsListSpec.toSearchParams({
      limit,
      sortBy: model.sortBy,
      sortOrder: model.sortOrder,
      ...(model.cursor !== null ? { cursor: model.cursor } : {}),
      filters:
        model.search.trim().length > 0
          ? { type: { contains: model.search.trim() } }
          : undefined,
    });
    const scopeKey = `audit:${model.sortBy}:${model.sortOrder}:${model.search.trim().toLowerCase()}`;

    return h.section.class("space-y-6 px-5 pb-8 md:px-7").children(
      PageHeader(h, {
        eyebrow: "Observability",
        title: "Audit & domain events",
        description:
          "Inspect immutable tenant domain events and drain queued outbox work.",
        actions: h.props.admin
          ? Button(h, {
              size: "sm",
              variant: "outline",
              props: { disabled: model.draining },
              onPress: AuditMessage.ClickedDrain(),
            }).children(model.draining ? "Draining..." : "Drain pending jobs")
          : undefined,
      }),
      AdminGate(
        h,
        { allowed: h.props.admin },
        SectionCard(
          h,
          {
            title: "Domain event outbox",
            description: "Filter by event type or sort chronologically.",
          },
          h.div.class("space-y-4").children(
            FilterSortToolbar(h, {
              searchValue: model.search,
              searchLabel: "Filter event type",
              searchPlaceholder: "Search by event type...",
              onSearch: (value) => AuditMessage.UpdatedSearch({ value }),
              sortBy: model.sortBy,
              sortOptions: SORT_OPTIONS,
              onSortBy: (value) =>
                AuditMessage.UpdatedSortBy({
                  value:
                    value === "type" || value === "id" ? value : "createdAt",
                }),
              sortOrder: model.sortOrder,
              onToggleSortOrder: AuditMessage.ToggledSortOrder(),
            }),
            h.queries.jobs !== undefined
              ? QueryView(h, h.queries.jobs, {
                  isEmpty: (rows) => rows.length === 0,
                  emptyTitle: "No domain events recorded",
                  emptyDescription:
                    "Durable tenant events appear here as workflows execute.",
                  render: (rows) => {
                    const filtered = rows.filter((row) => {
                      const q = model.search.trim().toLowerCase();
                      return (
                        q.length === 0 ||
                        row.type.toLowerCase().includes(q) ||
                        row.id.toLowerCase().includes(q)
                      );
                    });
                    const page = buildClientListPage({
                      items: filtered,
                      sortBy: model.sortBy,
                      sortOrder: model.sortOrder,
                      limit,
                      cursor: model.cursor ?? undefined,
                      encodeCursor: AuditJobsListSpec.encodeCursor,
                      decodeCursor: AuditJobsListSpec.decodeCursor,
                      getId: (item) => item.id,
                      getSortValue: (item, field) => {
                        switch (field) {
                          case "type":
                            return item.type;
                          case "id":
                            return item.id;
                          case "createdAt":
                            return item.createdAt;
                        }
                      },
                      scopeKey,
                      searchParams,
                    });
                    return h.div.class("space-y-4").children(
                      Table(h).children(
                        TableHeader(h).children(
                          TableRow(h).children(
                            TableHead(h).children("Event"),
                            TableHead(h).children("Status"),
                            TableHead(h).children("Created"),
                            TableHead(h).children("Trace"),
                          ),
                        ),
                        TableBody(h).children(
                          page.items.map((ev) =>
                            TableRow(h)
                              .key(ev.id)
                              .children(
                                TableCell(h, {
                                  class: "font-mono text-xs font-medium",
                                }).children(ev.type),
                                TableCell(h).children(
                                  Badge(h, {
                                    variant: ev.publishedAt
                                      ? "secondary"
                                      : "default",
                                  }).children(
                                    ev.publishedAt ? "Published" : "Pending",
                                  ),
                                ),
                                TableCell(h).children(
                                  new Date(ev.createdAt).toLocaleString(),
                                ),
                                TableCell(h, {
                                  class: "font-mono text-[11px] text-muted-foreground",
                                }).children(
                                  ev.traceContext?.traceparent.slice(0, 24) ?? "-",
                                ),
                              ),
                          ),
                        ),
                      ),
                      PaginationBar(h, {
                        page,
                        onPrevious: AuditMessage.ClickedPrevPage({
                          cursor: page.prevCursor ?? "",
                        }),
                        onNext: AuditMessage.ClickedNextPage({
                          cursor: page.nextCursor ?? "",
                        }),
                      }),
                    );
                  },
                })
              : undefined,
          ),
        ),
      ),
    );
  },
});
