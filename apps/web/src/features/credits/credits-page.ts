import { LedgerEntrySchema } from "@tx-agent-kit/application/api";
import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  FilterSortToolbar,
  ListView,
  QueryView,
  SEARCH_PAUSE,
  searchFilter,
} from "@/components/shared/query-view";
import { PageHeader, SectionCard, StatCard } from "@/components/shared/section-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ToastProvider, toast } from "@/components/ui/sonner";
import { formatErrorMessage } from "@/lib/errors";
import { PieChartIcon, ShieldAlertIcon, TrendingUpIcon } from "@/lib/icons";
import { LedgerTable } from "./components/ledger-table";
import { SpendCapForm } from "./components/spend-cap-form";
import {
  CreditsLedgerQuery,
  CreditsQuery,
  SetSpendCapCommand,
} from "./queries";

const KindFilter = Schema.Literals(["all", ...LedgerEntrySchema.fields.kind.literals]);
const SortField = Schema.Literals(["createdAt", "amount", "kind"]);

const KIND_LABELS: Record<typeof KindFilter.Type, string> = {
  all: "All kinds",
  grant: "Grant",
  reserve: "Reserve",
  settle: "Settle",
  release: "Release",
  refund: "Refund",
};

const SORT_LABELS: Record<typeof SortField.Type, string> = {
  createdAt: "Sort: Date",
  amount: "Sort: Amount",
  kind: "Sort: Kind",
};

const CreditsMessage = UiSchema.TaggedEnum({
  UpdatedCapInput: { value: Schema.String },
  SubmittedCap: {},
  SavedCap: {},
  CapFailed: { message: Schema.String },
  UpdatedSearch: { value: Schema.String },
  PickedKind: { value: KindFilter },
  PickedSort: { value: SortField },
  ToggledSortOrder: {},
  ChangedPage: { cursor: Schema.String },
});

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
    kind: KindFilter,
    sortBy: SortField,
    sortOrder: Schema.Literals(["asc", "desc"]),
    cursor: Schema.optional(Schema.String),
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
      debounce: SEARCH_PAUSE,
      args: ({ props, model }) => ({
        params: { tenantId: props.tenantId },
        query: {
          limit: props.pageSize ?? 10,
          cursor: model.cursor,
          sortBy: model.sortBy,
          sortOrder: model.sortOrder,
          filters: {
            kind: model.kind === "all" ? undefined : { eq: model.kind },
            reference: searchFilter(model.search),
          },
        },
      }),
    },
  },
}).make({
  init: () => ({
    capDraft: null,
    submittingCap: false,
    capError: "",
    search: "",
    kind: "all" as const,
    sortBy: "createdAt" as const,
    sortOrder: "desc" as const,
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
      // A cursor belongs to one search, filter and order, so each change starts at the first page.
      UpdatedSearch: ({ value }) => $.evolve({ search: value, cursor: undefined }),
      PickedKind: ({ value }) => $.evolve({ kind: value, cursor: undefined }),
      PickedSort: ({ value }) => $.evolve({ sortBy: value, cursor: undefined }),
      ToggledSortOrder: () =>
        $.evolve({
          sortOrder: $.model.sortOrder === "asc" ? "desc" : "asc",
          cursor: undefined,
        }),
      ChangedPage: ({ cursor }) => $.evolve({ cursor }),
    }),
  view: (h, model) => {
    const filtered = model.search.trim() !== "" || model.kind !== "all";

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
                    "A payment was disputed, or was refunded after its credits had been used. After a refund, buying credits covers what is missing and unfreezes them.",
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
                value: account.usedCredits.toLocaleString(),
                detail: "Total settled credits",
                icon: TrendingUpIcon,
              }),
            ),
            h.props.admin
              ? SpendCapForm(h, {
                  value: capInputValue,
                  submitting: model.submittingCap,
                  error: model.capError,
                  onSubmit: CreditsMessage.SubmittedCap(),
                  onChange: (value) => CreditsMessage.UpdatedCapInput({ value }),
                })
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
            search: {
              label: "Search ledger reference",
              placeholder: "Filter by reference...",
              value: model.search,
              onUpdate: (value) => CreditsMessage.UpdatedSearch({ value }),
            },
            filter: {
              label: "Filter ledger kind",
              labels: KIND_LABELS,
              value: model.kind,
              onPick: (value) => CreditsMessage.PickedKind({ value }),
            },
            sort: {
              labels: SORT_LABELS,
              value: model.sortBy,
              onPick: (value) => CreditsMessage.PickedSort({ value }),
            },
            sortOrder: model.sortOrder,
            onToggleSortOrder: CreditsMessage.ToggledSortOrder(),
          }),
          ListView(h, h.queries.ledger, {
            emptyTitle: filtered ? "No ledger entries match" : "No ledger entries yet",
            emptyDescription: filtered
              ? "Try another reference or kind."
              : "Your credit history will appear here.",
            onPage: (cursor) => CreditsMessage.ChangedPage({ cursor }),
            render: (entries) => LedgerTable(h, entries),
          }),
        ),
      ),
    );
  },
});
