import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AdminGate } from "@/components/shared/admin-gate";
import {
  FilterSortToolbar,
  ListView,
  SEARCH_PAUSE,
  searchFilter,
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
import { AuditQuery, DrainJobsCommand } from "./queries";

const StatusFilter = Schema.Literals(["all", "pending", "published"]);
const SortField = Schema.Literals(["createdAt", "type", "id"]);

const STATUS_LABELS: Record<typeof StatusFilter.Type, string> = {
  all: "All events",
  pending: "Pending",
  published: "Published",
};

const SORT_LABELS: Record<typeof SortField.Type, string> = {
  createdAt: "Sort: Created",
  type: "Sort: Event type",
  id: "Sort: ID",
};

const AuditMessage = UiSchema.TaggedEnum({
  UpdatedSearch: { value: Schema.String },
  PickedStatus: { value: StatusFilter },
  PickedSort: { value: SortField },
  ToggledSortOrder: {},
  ChangedPage: { cursor: Schema.String },
  ClickedDrain: {},
  Drained: {
    delivered: Schema.Int,
    failed: Schema.Int,
    emailsSent: Schema.Int,
  },
  DrainFailed: { message: Schema.String },
});

export const AuditPage = Html.component({
  name: "AuditPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    admin: Schema.Boolean,
    pageSize: Schema.optional(Schema.Number),
  }),
  model: Schema.Struct({
    search: Schema.String,
    status: StatusFilter,
    sortBy: SortField,
    sortOrder: Schema.Literals(["asc", "desc"]),
    cursor: Schema.optional(Schema.String),
    draining: Schema.Boolean,
  }),
  message: AuditMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    jobs: {
      query: AuditQuery,
      debounce: SEARCH_PAUSE,
      args: ({ props, model }) =>
        props.admin
          ? {
              params: { tenantId: props.tenantId },
              query: {
                limit: props.pageSize ?? 10,
                cursor: model.cursor,
                sortBy: model.sortBy,
                sortOrder: model.sortOrder,
                filters: {
                  type: searchFilter(model.search),
                  publishedAt:
                    model.status === "all"
                      ? undefined
                      : { isNull: model.status === "pending" },
                },
              },
            }
          : undefined,
    },
  },
}).make({
  init: () => ({
    search: "",
    status: "all" as const,
    sortBy: "createdAt" as const,
    sortOrder: "desc" as const,
    draining: false,
  }),
  head: () => [Head.title("Audit & outbox events")],
  update: ($, message) =>
    AuditMessage.match(message, {
      // A cursor belongs to one search, filter and order, so each change starts at the first page.
      UpdatedSearch: ({ value }) => $.evolve({ search: value, cursor: undefined }),
      PickedStatus: ({ value }) => $.evolve({ status: value, cursor: undefined }),
      PickedSort: ({ value }) => $.evolve({ sortBy: value, cursor: undefined }),
      ToggledSortOrder: () =>
        $.evolve({
          sortOrder: $.model.sortOrder === "asc" ? "desc" : "asc",
          cursor: undefined,
        }),
      ChangedPage: ({ cursor }) => $.evolve({ cursor }),
      ClickedDrain: () =>
        $.evolve({ draining: true }).run(
          DrainJobsCommand.make({
            params: { tenantId: $.props.tenantId },
          }).pipe(
            Command.match({
              onSuccess: (result) => AuditMessage.Drained(result),
              onFailure: (err) =>
                AuditMessage.DrainFailed({ message: formatErrorMessage(err) }),
            }),
          ),
        ),
      Drained: ({ delivered, failed, emailsSent }) =>
        $.send(
          ToastProvider,
          failed > 0
            ? toast.error({
                id: "audit-drain",
                title: `Events that failed: ${failed}`,
                description: "The worker tries them again later.",
              })
            : toast.success({
                id: "audit-drain",
                title: "Pending jobs drained.",
                description: `Events delivered: ${delivered}. Emails sent: ${emailsSent}.`,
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
    const filtered = model.search.trim() !== "" || model.status !== "all";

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
              search: {
                label: "Filter event type",
                placeholder: "Search by event type...",
                value: model.search,
                onUpdate: (value) => AuditMessage.UpdatedSearch({ value }),
              },
              filter: {
                label: "Filter event status",
                labels: STATUS_LABELS,
                value: model.status,
                onPick: (value) => AuditMessage.PickedStatus({ value }),
              },
              sort: {
                labels: SORT_LABELS,
                value: model.sortBy,
                onPick: (value) => AuditMessage.PickedSort({ value }),
              },
              sortOrder: model.sortOrder,
              onToggleSortOrder: AuditMessage.ToggledSortOrder(),
            }),
            h.queries.jobs !== undefined
              ? ListView(h, h.queries.jobs, {
                  emptyTitle: filtered
                    ? "No domain events match"
                    : "No domain events recorded",
                  emptyDescription: filtered
                    ? "Try another event type or status."
                    : "Durable tenant events appear here as workflows execute.",
                  onPage: (cursor) => AuditMessage.ChangedPage({ cursor }),
                  render: (events) =>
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
                        events.map((ev) =>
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
                })
              : undefined,
          ),
        ),
      ),
    );
  },
});
