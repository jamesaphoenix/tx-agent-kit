import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/app/command-form";
import {
  FilterSortToolbar,
  PaginationBar,
  QueryView,
} from "@/components/app/query-view";
import { PageHeader, SectionCard, StatCard } from "@/components/app/section-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ToastProvider, toast } from "@/components/ui/sonner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatErrorMessage } from "@/lib/errors";
import { PieChartIcon, ShieldAlertIcon, TrendingUpIcon } from "@/lib/icons";
import { buildClientListPage, CreditsLedgerListSpec } from "@/lib/list-query";
import {
  CreditsLedgerQuery,
  CreditsQuery,
  CreditsUsageQuery,
  SetSpendCapCommand,
} from "@/queries";

const LedgerSortField = Schema.Literals(["createdAt", "amount", "kind", "id"]);

const CreditsMessage = UiSchema.TaggedEnum({
  UpdatedCapInput: { value: Schema.String },
  SubmittedCap: {},
  SavedCap: {},
  CapFailed: { message: Schema.String },
  UpdatedSearch: { value: Schema.String },
  UpdatedKindFilter: { value: Schema.String },
  UpdatedSortBy: { value: LedgerSortField },
  ToggledSortOrder: {},
  ClickedNextPage: { cursor: Schema.String },
  ClickedPrevPage: { cursor: Schema.String },
});

const KIND_OPTIONS = [
  { value: "all", label: "All kinds" },
  { value: "grant", label: "Grant" },
  { value: "reserve", label: "Reserve" },
  { value: "settle", label: "Settle" },
  { value: "release", label: "Release" },
  { value: "refund", label: "Refund" },
];

const SORT_OPTIONS = [
  { value: "createdAt", label: "Sort: Date" },
  { value: "amount", label: "Sort: Amount" },
  { value: "kind", label: "Sort: Kind" },
];

export const CreditsPage = Html.component({
  name: "CreditsPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    admin: Schema.Boolean,
    pageSize: Schema.optional(Schema.Number),
  }),
  model: Schema.Struct({
    capDraft: Schema.NullOr(Schema.String),
    submittingCap: Schema.Boolean,
    capError: Schema.String,
    search: Schema.String,
    kindFilter: Schema.String,
    sortBy: LedgerSortField,
    sortOrder: Schema.Literals(["asc", "desc"]),
    cursor: Schema.NullOr(Schema.String),
  }),
  message: CreditsMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    account: {
      query: CreditsQuery,
      args: ({ props }) => ({ tenantId: props.tenantId }),
    },
    ledger: {
      query: CreditsLedgerQuery,
      args: ({ props }) => ({ tenantId: props.tenantId }),
    },
    usage: {
      query: CreditsUsageQuery,
      args: ({ props }) => ({ tenantId: props.tenantId }),
    },
  },
}).make({
  init: () => ({
    capDraft: null,
    submittingCap: false,
    capError: "",
    search: "",
    kindFilter: "all",
    sortBy: "createdAt" as const,
    sortOrder: "desc" as const,
    cursor: null,
  }),
  head: () => [Head.title("Credits & usage")],
  update: ($, message) =>
    CreditsMessage.match(message, {
      UpdatedCapInput: ({ value }) => $.evolve({ capDraft: value, capError: "" }),
      SubmittedCap: () => {
        const currentCap =
          $.queries.account._tag === "Success" &&
          $.queries.account.value.spendCap !== null
            ? String($.queries.account.value.spendCap)
            : "";
        const raw = ($.model.capDraft ?? currentCap).trim();
        let amount: number | null = null;
        if (raw.length > 0) {
          const parsed = Number(raw);
          if (!Number.isInteger(parsed) || parsed <= 0) {
            return $.evolve({
              capError: "Spend cap must be a positive whole number or blank.",
            });
          }
          amount = parsed;
        }
        return $.evolve({ submittingCap: true, capError: "" }).run(
          SetSpendCapCommand.make({
            params: { tenantId: $.props.tenantId },
            payload: { amount },
          }).pipe(
            Command.match({
              onSuccess: () => CreditsMessage.SavedCap(),
              onFailure: (err) =>
                CreditsMessage.CapFailed({ message: formatErrorMessage(err) }),
            }),
          ),
        );
      },
      SavedCap: () =>
        $.send(
          ToastProvider,
          toast.success({ id: "spend-cap-saved", title: "Spend cap saved." }),
        ).evolve({ submittingCap: false, capError: "" }),
      CapFailed: ({ message: error }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "spend-cap-error",
            title: "Unable to save spend cap",
            description: error,
          }),
        ).evolve({ submittingCap: false, capError: error }),
      UpdatedSearch: ({ value }) => $.evolve({ search: value, cursor: null }),
      UpdatedKindFilter: ({ value }) =>
        $.evolve({ kindFilter: value, cursor: null }),
      UpdatedSortBy: ({ value }) => $.evolve({ sortBy: value, cursor: null }),
      ToggledSortOrder: () =>
        $.evolve({
          sortOrder: $.model.sortOrder === "asc" ? "desc" : "asc",
          cursor: null,
        }),
      ClickedNextPage: ({ cursor }) => $.evolve({ cursor }),
      ClickedPrevPage: ({ cursor }) => $.evolve({ cursor }),
    }),
  view: (h, model) => {
    const limit = h.props.pageSize ?? 10;
    const kindValue =
      model.kindFilter === "grant" ||
      model.kindFilter === "reserve" ||
      model.kindFilter === "settle" ||
      model.kindFilter === "release" ||
      model.kindFilter === "refund"
        ? model.kindFilter
        : undefined;

    const searchParams = CreditsLedgerListSpec.toSearchParams({
      limit,
      sortBy: model.sortBy,
      sortOrder: model.sortOrder,
      ...(model.cursor !== null ? { cursor: model.cursor } : {}),
      filters: {
        ...(kindValue !== undefined ? { kind: { eq: kindValue } } : {}),
        ...(model.search.trim().length > 0
          ? { reference: { contains: model.search.trim() } }
          : {}),
      },
    });
    const scopeKey = `ledger:${model.sortBy}:${model.sortOrder}:${model.kindFilter}:${model.search.trim().toLowerCase()}`;

    const totalUsage =
      h.queries.usage._tag === "Success"
        ? h.queries.usage.value.reduce((sum, row) => sum + row.amount, 0)
        : 0;

    return h.section.class("space-y-6 px-5 pb-8 md:px-7").children(
      PageHeader(h, {
        eyebrow: "Financial ledger",
        title: "Credits & usage",
        description:
          "Track your available balance, monthly spending limit, and credit history.",
      }),
      QueryView(h, h.queries.account, {
        render: (account) => {
          const capInputValue =
            model.capDraft ??
            (account.spendCap !== null ? String(account.spendCap) : "");
          return h.div.class("space-y-5").children(
            account.frozen
              ? Alert(h, { variant: "destructive" }).children(
                  AlertTitle(h).children("Credits frozen"),
                  AlertDescription(h).children(
                    "Credits are frozen while a payment dispute is reviewed.",
                  ),
                )
              : undefined,
            h.div.class("grid gap-4 sm:grid-cols-3").children(
              StatCard(h, {
                label: "Available credits",
                value: account.balance.toLocaleString(),
                detail: "Current organization balance",
                icon: PieChartIcon,
              }),
              StatCard(h, {
                label: "Monthly spend cap",
                value:
                  account.spendCap !== null
                    ? account.spendCap.toLocaleString()
                    : "Unlimited",
                detail:
                  account.spendCap !== null
                    ? "Active monthly limit"
                    : "No monthly cap configured",
                icon: ShieldAlertIcon,
              }),
              StatCard(h, {
                label: "Finalized usage",
                value: totalUsage.toLocaleString(),
                detail: "Total settled credits",
                icon: TrendingUpIcon,
              }),
            ),
            h.props.admin
              ? SectionCard(
                  h,
                  {
                    title: "Spending limit",
                    description:
                      "Set the maximum credits your organization can use each month.",
                  },
                  CommandFormView(
                    h,
                    {
                      submitting: model.submittingCap,
                      submitLabel: "Save spending cap",
                      submittingLabel: "Saving...",
                      error: model.capError,
                      onSubmit: CreditsMessage.SubmittedCap(),
                    },
                    Field(h, { class: "max-w-md" }).children(
                      FieldLabel(h)
                        .attr("for", "monthly-credit-cap")
                        .children("Monthly credit cap"),
                      Input(h, {
                        props: {
                          value: capInputValue,
                          disabled: model.submittingCap,
                        },
                        onUpdate: ({ value }) =>
                          CreditsMessage.UpdatedCapInput({ value }),
                      }).attrs({
                        id: "monthly-credit-cap",
                        type: "number",
                        min: "1",
                        step: "1",
                        placeholder: "No cap",
                      }),
                      FieldDescription(h).children(
                        "Leave blank for unlimited credit usage.",
                      ),
                    ),
                  ),
                )
              : undefined,
          );
        },
      }),
      SectionCard(
        h,
        {
          title: "Credit ledger",
          description:
            "Complete history of credit grants, purchases, reservations, and usage.",
        },
        h.div.class("space-y-4").children(
          FilterSortToolbar(h, {
            searchValue: model.search,
            searchLabel: "Search ledger reference",
            searchPlaceholder: "Filter by reference...",
            onSearch: (value) => CreditsMessage.UpdatedSearch({ value }),
            statusValue: model.kindFilter,
            statusLabel: "Filter ledger kind",
            statusOptions: KIND_OPTIONS,
            onStatus: (value) => CreditsMessage.UpdatedKindFilter({ value }),
            sortBy: model.sortBy,
            sortOptions: SORT_OPTIONS,
            onSortBy: (value) =>
              CreditsMessage.UpdatedSortBy({
                value:
                  value === "amount" || value === "kind" || value === "id"
                    ? value
                    : "createdAt",
              }),
            sortOrder: model.sortOrder,
            onToggleSortOrder: CreditsMessage.ToggledSortOrder(),
          }),
          QueryView(h, h.queries.ledger, {
            isEmpty: (rows) => rows.length === 0,
            emptyTitle: "No ledger entries yet",
            emptyDescription: "Your credit history will appear here.",
            render: (rows) => {
              const filtered = rows.filter((row) => {
                if (kindValue !== undefined && row.kind !== kindValue) {
                  return false;
                }
                const q = model.search.trim().toLowerCase();
                if (q.length > 0 && !row.reference.toLowerCase().includes(q)) {
                  return false;
                }
                return true;
              });
              const page = buildClientListPage({
                items: filtered,
                sortBy: model.sortBy,
                sortOrder: model.sortOrder,
                limit,
                cursor: model.cursor ?? undefined,
                encodeCursor: CreditsLedgerListSpec.encodeCursor,
                decodeCursor: CreditsLedgerListSpec.decodeCursor,
                getId: (item) => item.id,
                getSortValue: (item, field) => {
                  switch (field) {
                    case "amount":
                      return item.amount;
                    case "kind":
                      return item.kind;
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
                      TableHead(h).children("Kind"),
                      TableHead(h).children("Reference"),
                      TableHead(h).children("Date"),
                      TableHead(h, { class: "text-right" }).children("Credits"),
                    ),
                  ),
                  TableBody(h).children(
                    page.items.map((row) =>
                      TableRow(h)
                        .key(row.id)
                        .children(
                          TableCell(h).children(
                            Badge(h, {
                              variant: "secondary",
                              class: "capitalize",
                            }).children(row.kind.replaceAll("_", " ")),
                          ),
                          TableCell(h, { class: "font-mono text-xs" }).children(
                            row.reference,
                          ),
                          TableCell(h).children(
                            new Date(row.createdAt).toLocaleString(),
                          ),
                          TableCell(h, {
                            class: "text-right font-mono tabular-nums",
                          }).children(
                            `${row.amount > 0 ? "+" : ""}${row.amount.toLocaleString()}`,
                          ),
                        ),
                    ),
                  ),
                ),
                PaginationBar(h, {
                  page,
                  onPrevious: CreditsMessage.ClickedPrevPage({
                    cursor: page.prevCursor ?? "",
                  }),
                  onNext: CreditsMessage.ClickedNextPage({
                    cursor: page.nextCursor ?? "",
                  }),
                }),
              );
            },
          }),
        ),
      ),
    );
  },
});
