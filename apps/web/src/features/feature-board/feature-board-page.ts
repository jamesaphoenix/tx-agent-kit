import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/shared/command-form";
import {
  FilterSortToolbar,
  PaginationBar,
  QueryView,
} from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { Textarea } from "@/components/ui/textarea";
import { formatErrorMessage } from "@/lib/errors";
import { Icon } from "@/lib/icon";
import { ChevronUpIcon } from "@/lib/icons";
import { buildClientListPage, FeaturesListSpec } from "@/lib/list-query";
import {
  CreateFeatureCommand,
  FeaturesQuery,
  SetFeatureStatusCommand,
  VoteFeatureCommand,
} from "./queries";

const FeatureSortField = Schema.Literals(["createdAt", "title", "status", "id"]);

type FeatureSortField = typeof FeatureSortField.Type;

const FeatureStatus = Schema.Literals([
  "open",
  "planned",
  "in_progress",
  "done",
]);

type FeatureStatus = typeof FeatureStatus.Type;

function parseFeatureStatus(value: string): FeatureStatus {
  switch (value) {
    case "planned":
    case "in_progress":
    case "done":
      return value;
    default:
      return "open";
  }
}

const FEATURE_STATUS_LABELS: Record<FeatureStatus, string> = {
  open: "Open",
  planned: "Planned",
  in_progress: "In progress",
  done: "Done",
};

function formatFeatureStatus(status: string): string {
  switch (status) {
    case "open":
    case "planned":
    case "in_progress":
    case "done":
      return FEATURE_STATUS_LABELS[status];
    default:
      return status.replaceAll("_", " ");
  }
}

const FeaturesMessage = UiSchema.TaggedEnum({
  UpdatedSearch: { value: Schema.String },
  UpdatedStatusFilter: { value: Schema.String },
  UpdatedSortBy: { value: FeatureSortField },
  ToggledSortOrder: {},
  ClickedNextPage: { cursor: Schema.String },
  ClickedPrevPage: { cursor: Schema.String },
  UpdatedNewTitle: { value: Schema.String },
  UpdatedNewDescription: { value: Schema.String },
  SubmittedFeature: {},
  CreatedFeature: {},
  ClickedVote: { id: Schema.String },
  VotedFeature: {},
  ChangedFeatureStatus: { id: Schema.String, status: FeatureStatus },
  UpdatedFeatureStatus: {},
  CommandFailed: {
    message: Schema.String,
    rollbackVoteId: Schema.optional(Schema.String),
  },
});

const STATUS_OPTIONS = [
  { value: "all", label: "All statuses" },
  { value: "open", label: "Open" },
  { value: "planned", label: "Planned" },
  { value: "in_progress", label: "In progress" },
  { value: "done", label: "Done" },
];

const SORT_OPTIONS = [
  { value: "createdAt", label: "Sort: Created" },
  { value: "title", label: "Sort: Title" },
  { value: "status", label: "Sort: Status" },
];

export const FeaturesPage = Html.component({
  name: "FeaturesPage",
  props: Schema.Struct({
    tenantId: Schema.String,
    admin: Schema.Boolean,
    pageSize: Schema.optional(Schema.Number),
  }),
  model: Schema.Struct({
    search: Schema.String,
    statusFilter: Schema.String,
    sortBy: FeatureSortField,
    sortOrder: Schema.Literals(["asc", "desc"]),
    cursor: Schema.NullOr(Schema.String),
    newTitle: Schema.String,
    newDescription: Schema.String,
    formError: Schema.String,
    submitting: Schema.Boolean,
    votedIds: Schema.Array(Schema.String),
  }),
  message: FeaturesMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    features: {
      query: FeaturesQuery,
      args: ({ props }) => ({ tenantId: props.tenantId }),
    },
  },
}).make({
  init: () => ({
    search: "",
    statusFilter: "all",
    sortBy: "createdAt" as const,
    sortOrder: "desc" as const,
    cursor: null,
    newTitle: "",
    newDescription: "",
    formError: "",
    submitting: false,
    votedIds: [],
  }),
  head: () => [Head.title("Feature board")],
  update: ($, message) =>
    FeaturesMessage.match(message, {
      UpdatedSearch: ({ value }) => $.evolve({ search: value, cursor: null }),
      UpdatedStatusFilter: ({ value }) =>
        $.evolve({ statusFilter: value, cursor: null }),
      UpdatedSortBy: ({ value }) => $.evolve({ sortBy: value, cursor: null }),
      ToggledSortOrder: () =>
        $.evolve({
          sortOrder: $.model.sortOrder === "asc" ? "desc" : "asc",
          cursor: null,
        }),
      ClickedNextPage: ({ cursor }) => $.evolve({ cursor }),
      ClickedPrevPage: ({ cursor }) => $.evolve({ cursor }),
      UpdatedNewTitle: ({ value }) =>
        $.evolve({ newTitle: value, formError: "" }),
      UpdatedNewDescription: ({ value }) =>
        $.evolve({ newDescription: value, formError: "" }),
      SubmittedFeature: () => {
        const title = $.model.newTitle.trim();
        if (title.length === 0) {
          return $.evolve({ formError: "Feature title is required." });
        }
        return $.evolve({ submitting: true, formError: "" }).run(
          CreateFeatureCommand.make({
            params: { tenantId: $.props.tenantId },
            payload: { title, description: $.model.newDescription.trim() },
          }).pipe(
            Command.match({
              onSuccess: () => FeaturesMessage.CreatedFeature(),
              onFailure: (err) =>
                FeaturesMessage.CommandFailed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        );
      },
      CreatedFeature: () =>
        $.send(
          ToastProvider,
          toast.success({ id: "feature-created", title: "Feature created." }),
        ).evolve({
          submitting: false,
          newTitle: "",
          newDescription: "",
          formError: "",
          cursor: null,
        }),
      ClickedVote: ({ id }) => {
        const alreadyVoted = $.model.votedIds.includes(id);
        return $.evolve({
          votedIds: alreadyVoted
            ? $.model.votedIds
            : [...$.model.votedIds, id],
        }).run(
          VoteFeatureCommand.make({
            params: { tenantId: $.props.tenantId, id },
          }).pipe(
            Command.match({
              onSuccess: () => FeaturesMessage.VotedFeature(),
              onFailure: (err) =>
                FeaturesMessage.CommandFailed({
                  message: formatErrorMessage(err),
                  ...(!alreadyVoted ? { rollbackVoteId: id } : {}),
                }),
            }),
          ),
        );
      },
      VotedFeature: () =>
        $.send(
          ToastProvider,
          toast.success({ id: "feature-voted", title: "Vote recorded." }),
        ),
      ChangedFeatureStatus: ({ id, status }) =>
        $.run(
          SetFeatureStatusCommand.make({
            params: { tenantId: $.props.tenantId, id },
            payload: { status },
          }).pipe(
            Command.match({
              onSuccess: () => FeaturesMessage.UpdatedFeatureStatus(),
              onFailure: (err) =>
                FeaturesMessage.CommandFailed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        ),
      UpdatedFeatureStatus: () =>
        $.send(
          ToastProvider,
          toast.success({
            id: "feature-status",
            title: "Feature status updated.",
          }),
        ),
      CommandFailed: ({ message: error, rollbackVoteId }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "feature-error",
            title: "Feature action failed",
            description: error,
          }),
        ).evolve({
          submitting: false,
          formError: error,
          ...(rollbackVoteId !== undefined
            ? {
                votedIds: $.model.votedIds.filter(
                  (votedId) => votedId !== rollbackVoteId,
                ),
              }
            : {}),
        }),
    }),
  view: (h, model) => {
    const limit = h.props.pageSize ?? 5;
    const statusFilterValue =
      model.statusFilter === "open" ||
      model.statusFilter === "planned" ||
      model.statusFilter === "in_progress" ||
      model.statusFilter === "done"
        ? model.statusFilter
        : undefined;

    const searchParams = FeaturesListSpec.toSearchParams({
      limit,
      sortBy: model.sortBy,
      sortOrder: model.sortOrder,
      ...(model.cursor !== null ? { cursor: model.cursor } : {}),
      filters: {
        ...(statusFilterValue !== undefined
          ? { status: { eq: statusFilterValue } }
          : {}),
        ...(model.search.trim().length > 0
          ? { title: { contains: model.search.trim() } }
          : {}),
      },
    });
    const scopeKey = `features:${model.sortBy}:${model.sortOrder}:${model.statusFilter}:${model.search.trim().toLowerCase()}`;

    return h.section.class("space-y-6 px-5 pb-8 md:px-7").children(
      PageHeader(h, {
        eyebrow: "Product planning",
        title: "Features",
        description:
          "Track, prioritize, and vote on upcoming product improvements.",
      }),
      FilterSortToolbar(h, {
        searchValue: model.search,
        searchLabel: "Search features",
        searchPlaceholder: "Search features by title...",
        onSearch: (value) => FeaturesMessage.UpdatedSearch({ value }),
        statusValue: model.statusFilter,
        statusLabel: "Filter feature status",
        statusOptions: STATUS_OPTIONS,
        onStatus: (value) => FeaturesMessage.UpdatedStatusFilter({ value }),
        sortBy: model.sortBy,
        sortOptions: SORT_OPTIONS,
        onSortBy: (value) =>
          FeaturesMessage.UpdatedSortBy({
            value:
              value === "title" || value === "status" || value === "id"
                ? value
                : "createdAt",
          }),
        sortOrder: model.sortOrder,
        onToggleSortOrder: FeaturesMessage.ToggledSortOrder(),
      }),
      h.div
        .class("grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]")
        .children(
        h.div.class("space-y-4").children(
          QueryView(h, h.queries.features, {
            isEmpty: (rows) => rows.length === 0,
            emptyTitle: "No features yet",
            emptyDescription:
              "Create the first feature request to start prioritizing work.",
            render: (rows) => {
              const filtered = rows.filter((feature) => {
                if (
                  statusFilterValue !== undefined &&
                  feature.status !== statusFilterValue
                ) {
                  return false;
                }
                const q = model.search.trim().toLowerCase();
                if (
                  q.length > 0 &&
                  !`${feature.title} ${feature.description}`
                    .toLowerCase()
                    .includes(q)
                ) {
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
                encodeCursor: FeaturesListSpec.encodeCursor,
                decodeCursor: FeaturesListSpec.decodeCursor,
                getId: (item) => item.id,
                getSortValue: (item, field) => {
                  switch (field) {
                    case "title":
                      return item.title;
                    case "status":
                      return item.status;
                    case "id":
                      return item.id;
                    case "createdAt":
                      return item.createdAt;
                  }
                },
                scopeKey,
                searchParams,
              });

              return h.div.class("space-y-3").children(
                page.items.length === 0
                  ? h.p
                      .class("text-sm text-muted-foreground py-6 text-center")
                      .children("No features match the active filters.")
                  : page.items.map((feature) => {
                      const voted = model.votedIds.includes(feature.id);
                      return Card(h, {
                        class: "gap-3 p-5",
                      })
                        .key(feature.id)
                        .children(
                          h.div
                            .class("flex items-start gap-3")
                            .children(
                              Button(h, {
                                variant: voted ? "default" : "secondary",
                                size: "sm",
                                class: "shrink-0",
                                onPress: FeaturesMessage.ClickedVote({
                                  id: feature.id,
                                }),
                              })
                                .attr("aria-label", `Vote for ${feature.title}`)
                                .children(
                                  Icon(h, ChevronUpIcon, { class: "size-3.5" }),
                                  voted ? "Voted" : "Upvote",
                                ),
                              h.h3
                                .class("min-w-0 flex-1 pt-0.5 text-sm font-semibold leading-snug")
                                .children(feature.title),
                              Badge(h, {
                                variant: "secondary",
                                class: "shrink-0",
                              }).children(formatFeatureStatus(feature.status)),
                            ),
                          feature.description.length > 0
                            ? h.p
                                .class("text-sm text-muted-foreground")
                                .children(feature.description)
                            : undefined,
                          h.props.admin
                            ? h.div.class("flex items-center gap-2").children(
                                h.span
                                  .class("text-xs text-muted-foreground")
                                  .children("Status:"),
                                NativeSelect(h, {
                                  size: "sm",
                                  value: feature.status,
                                  onChange: ({ value }) =>
                                    FeaturesMessage.ChangedFeatureStatus({
                                      id: feature.id,
                                      status: parseFeatureStatus(value),
                                    }),
                                })
                                  .attr(
                                    "aria-label",
                                    `Status for ${feature.title}`,
                                  )
                                  .children(
                                    ["open", "planned", "in_progress", "done"].map(
                                      (status) =>
                                        NativeSelectOption(h)
                                          .key(status)
                                          .attr("value", status)
                                          .children(formatFeatureStatus(status)),
                                    ),
                                  ),
                              )
                            : undefined,
                        );
                    }),
                PaginationBar(h, {
                  page,
                  onPrevious: FeaturesMessage.ClickedPrevPage({
                    cursor: page.prevCursor ?? "",
                  }),
                  onNext: FeaturesMessage.ClickedNextPage({
                    cursor: page.nextCursor ?? "",
                  }),
                }),
              );
            },
          }),
        ),
        SectionCard(
          h,
          {
            title: "Propose a feature",
            description: "Submit a new feature request for this organization.",
            class: "lg:sticky lg:top-6",
          },
          CommandFormView(
            h,
            {
              submitting: model.submitting,
              submitLabel: "Create feature",
              submittingLabel: "Creating...",
              error: model.formError,
              onSubmit: FeaturesMessage.SubmittedFeature(),
            },
            Field(h).children(
              FieldLabel(h)
                .attr("for", "feature-title")
                .children("Feature title"),
              Input(h, {
                props: { value: model.newTitle, disabled: model.submitting },
                onUpdate: ({ value }) =>
                  FeaturesMessage.UpdatedNewTitle({ value }),
              }).attrs({
                id: "feature-title",
                placeholder: "Add dark mode toggle",
              }),
            ),
            Field(h).children(
              FieldLabel(h)
                .attr("for", "feature-desc")
                .children("Description"),
              Textarea(h, {
                props: {
                  value: model.newDescription,
                  disabled: model.submitting,
                },
                onUpdate: ({ value }) =>
                  FeaturesMessage.UpdatedNewDescription({ value }),
              }).attrs({
                id: "feature-desc",
                placeholder: "Describe the user problem and expected outcome",
              }),
            ),
          ),
        ),
      ),
    );
  },
});
