import {
  operationCatalog,
  type OperationCatalogEntry,
} from "@tx-agent-kit/application/api";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { QueryView } from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CapabilitiesQuery } from "@/features/auth/queries";

const ResourceExplorerMessage = UiSchema.TaggedEnum({
  UpdatedQuery: { value: Schema.String },
  PickedGroup: { group: Schema.String },
  SelectedOperation: { id: Schema.String },
});

const GROUPS = [
  "all",
  ...Array.from(new Set(operationCatalog.map((op) => op.group))).sort(),
];

function matchesCatalogFilter(
  entry: OperationCatalogEntry,
  group: string,
  query: string,
): boolean {
  if (group !== "all" && entry.group !== group) return false;
  const q = query.trim().toLowerCase();
  if (q.length === 0) return true;
  return (
    entry.id.toLowerCase().includes(q) ||
    entry.command.toLowerCase().includes(q) ||
    entry.path.toLowerCase().includes(q) ||
    entry.group.toLowerCase().includes(q)
  );
}

/**
 * Schema-driven ResourceExplorer backed directly by `@tx-agent-kit/application/api`
 * `operationCatalog` and live `CapabilitiesQuery` (replacing 100% of legacy `ra-core`).
 */
export const ResourceExplorer = Html.component({
  name: "ResourceExplorer",
  props: Schema.Struct({
    tenantId: Schema.String,
    initialGroup: Schema.optional(Schema.String),
    initialQuery: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({
    group: Schema.String,
    query: Schema.String,
    selectedId: Schema.NullOr(Schema.String),
  }),
  message: ResourceExplorerMessage,
  queries: {
    capabilities: {
      query: CapabilitiesQuery,
      args: ({ props }) => ({ query: { tenantId: props.tenantId } }),
    },
  },
}).make({
  init: ($) => ({
    group: $.props.initialGroup ?? "all",
    query: $.props.initialQuery ?? "",
    selectedId: operationCatalog[0]?.id ?? null,
  }),
  update: ($, message) =>
    ResourceExplorerMessage.match(message, {
      UpdatedQuery: ({ value }) => $.evolve({ query: value }),
      PickedGroup: ({ group }) => $.evolve({ group }),
      SelectedOperation: ({ id }) => $.evolve({ selectedId: id }),
    }),
  view: (h, model) => {
    const filtered = operationCatalog.filter((entry) =>
      matchesCatalogFilter(entry, model.group, model.query),
    );
    const selected =
      filtered.find((entry) => entry.id === model.selectedId) ?? filtered[0];

    return h.section.class("space-y-6 px-5 pb-8 md:px-7").children(
      PageHeader(h, {
        eyebrow: "Resource Explorer",
        title: "Data & Operation Catalog",
        description:
          "Inspect live application resources, access policies, and effect contracts directly from the operation catalog.",
      }),
      SectionCard(
        h,
        {
          title: `Operations (${filtered.length} of ${operationCatalog.length})`,
          description:
            "Filter by domain group or search by command, operation ID, or HTTP path.",
        },
        h.div.class("space-y-4").children(
          h.div.class("flex flex-wrap items-center gap-3").children(
            h.div.class("min-w-[220px] flex-1 max-w-md").children(
              Input(h, {
                props: { value: model.query },
                onUpdate: ({ value }) =>
                  ResourceExplorerMessage.UpdatedQuery({ value }),
              }).attrs({
                type: "search",
                "aria-label": "Search operations",
                placeholder: "Search by operation, command, or path...",
              }),
            ),
            NativeSelect(h, {
              value: model.group,
              onChange: ({ value }) =>
                ResourceExplorerMessage.PickedGroup({ group: value }),
            })
              .attr("aria-label", "Filter operation group")
              .children(
                GROUPS.map((group) =>
                  NativeSelectOption(h)
                    .key(group)
                    .attr("value", group)
                    .children(group === "all" ? "All groups" : group),
                ),
              ),
          ),
          Table(h).children(
            TableHeader(h).children(
              TableRow(h).children(
                TableHead(h).children("Operation"),
                TableHead(h).children("Method"),
                TableHead(h).children("Command"),
                TableHead(h).children("Access"),
                TableHead(h).children("Effects"),
              ),
            ),
            TableBody(h).children(
              filtered.slice(0, 30).map((entry) =>
                TableRow(h, { class: "cursor-pointer" })
                  .key(entry.id)
                  .attr(
                    "data-state",
                    selected?.id === entry.id ? "selected" : undefined,
                  )
                  .on(
                    "click",
                    ResourceExplorerMessage.SelectedOperation({ id: entry.id }),
                  )
                  .children(
                    TableCell(h, { class: "font-mono text-xs font-medium" }).children(
                      entry.id,
                    ),
                    TableCell(h).children(
                      Badge(h, {
                        variant:
                          entry.method === "DELETE"
                            ? "destructive"
                            : "outline",
                        class:
                          entry.method === "GET"
                            ? "bg-background font-mono text-[11px]"
                            : "font-mono text-[11px]",
                      }).children(entry.method),
                    ),
                    TableCell(h, { class: "font-mono text-xs" }).children(
                      entry.command,
                    ),
                    TableCell(h).children(
                      Badge(h, {
                        variant: "outline",
                        class: "bg-background",
                      }).children(entry.access),
                    ),
                    TableCell(h).children(
                      h.div.class("flex flex-wrap gap-1").children(
                        entry.effects.readOnly
                          ? Badge(h, {
                              variant: "outline",
                              class: "bg-background",
                            }).children("Read-only")
                          : undefined,
                        entry.effects.billable
                          ? Badge(h, { variant: "default" }).children("Billable")
                          : undefined,
                        entry.effects.destructive
                          ? Badge(h, { variant: "destructive" }).children(
                              "Destructive",
                            )
                          : undefined,
                        entry.effects.idempotent
                          ? Badge(h, {
                              variant: "outline",
                              class: "bg-background",
                            }).children("Idempotent")
                          : undefined,
                      ),
                    ),
                  ),
              ),
            ),
          ),
        ),
      ),
      selected !== undefined
        ? SectionCard(
            h,
            {
              title: `Operation detail: ${selected.id}`,
              description: `${selected.method} ${selected.path}`,
            },
            h.dl.class("grid gap-4 sm:grid-cols-3 text-sm").children(
              h.div.children(
                h.dt.class("text-xs text-muted-foreground").children("CLI command"),
                h.dd.class("mt-1 font-mono text-xs").children(`pnpm cli ${selected.command}`),
              ),
              h.div.children(
                h.dt.class("text-xs text-muted-foreground").children("Access level"),
                h.dd.class("mt-1 font-medium").children(selected.access),
              ),
              h.div.children(
                h.dt.class("text-xs text-muted-foreground").children("Domain group"),
                h.dd.class("mt-1 font-medium").children(selected.group),
              ),
            ),
          )
        : undefined,
      SectionCard(
        h,
        {
          title: "Authorized tenant capabilities",
          description: "Live capabilities granted to the current session in this organization.",
        },
        QueryView(h, h.queries.capabilities, {
          isEmpty: (caps) => caps.length === 0,
          emptyTitle: "No live capability overrides",
          emptyDescription:
            "Capabilities returned by /api/capabilities appear here when active.",
          render: (caps) =>
            h.ul.class("divide-y divide-border text-sm").children(
              caps.slice(0, 15).map((cap) =>
                h.li
                  .key(cap.id)
                  .class("flex items-center justify-between gap-3 py-2.5")
                  .children(
                    h.div.children(
                      h.span.class("font-mono text-xs font-medium").children(cap.id),
                      h.span
                        .class("ml-2 text-xs text-muted-foreground")
                        .children(cap.path),
                    ),
                    Badge(h, { variant: "secondary" }).children(cap.status),
                  ),
              ),
            ),
        }),
      ),
    );
  },
});
