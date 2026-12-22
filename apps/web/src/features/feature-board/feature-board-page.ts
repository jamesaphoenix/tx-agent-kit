import { FeatureListQuery } from "@tx-agent-kit/application/api";
import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/shared/command-form";
import {
  ChoiceSelect,
  FilterSortToolbar,
  ListView,
  SEARCH_PAUSE,
  searchFilter,
} from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { Textarea } from "@/components/ui/textarea";
import { formatErrorMessage } from "@/lib/errors";
import { Icon } from "@/lib/icon";
import { ChevronUpIcon } from "@/lib/icons";
import {
  CreateFeatureCommand,
  FeaturesQuery,
  SetFeatureStatusCommand,
  VoteFeatureCommand,
} from "./queries";

const statuses = FeatureListQuery.filters.status.values;
const FeatureStatus = Schema.Literals(statuses);
const StatusFilter = Schema.Literals(["all", ...statuses]);
const SortField = Schema.Literals(["createdAt", "title", "status"]);

const STATUS_LABELS: Record<typeof FeatureStatus.Type, string> = {
  open: "Open",
  planned: "Planned",
  in_progress: "In progress",
  done: "Done",
};

const SORT_LABELS: Record<typeof SortField.Type, string> = {
  createdAt: "Sort: Created",
  title: "Sort: Title",
  status: "Sort: Status",
};

const FeaturesMessage = UiSchema.TaggedEnum({
  UpdatedSearch: { value: Schema.String },
  PickedStatus: { value: StatusFilter },
  PickedSort: { value: SortField },
  ToggledSortOrder: {},
  ChangedPage: { cursor: Schema.String },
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

export const FeaturesPage = Html.component({
  name: "FeaturesPage",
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
      debounce: SEARCH_PAUSE,
      args: ({ props, model }) => ({
        params: { tenantId: props.tenantId },
        query: {
          limit: props.pageSize ?? 5,
          cursor: model.cursor,
          sortBy: model.sortBy,
          sortOrder: model.sortOrder,
          filters: {
            status: model.status === "all" ? undefined : { eq: model.status },
            title: searchFilter(model.search),
          },
        },
      }),
    },
  },
}).make({
  init: () => ({
    search: "",
    status: "all" as const,
    sortBy: "createdAt" as const,
    sortOrder: "desc" as const,
    newTitle: "",
    newDescription: "",
    formError: "",
    submitting: false,
    votedIds: [],
  }),
  head: () => [Head.title("Feature board")],
  update: ($, message) =>
    FeaturesMessage.match(message, {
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
          cursor: undefined,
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
    const filtered = model.search.trim() !== "" || model.status !== "all";
    return h.section.class("space-y-6 px-5 pb-8 md:px-7").children(
      PageHeader(h, {
        eyebrow: "Product planning",
        title: "Features",
        description:
          "Track, prioritize, and vote on upcoming product improvements.",
      }),
      FilterSortToolbar(h, {
        search: {
          label: "Search features",
          placeholder: "Search features by title...",
          value: model.search,
          onUpdate: (value) => FeaturesMessage.UpdatedSearch({ value }),
        },
        filter: {
          label: "Filter feature status",
          labels: { all: "All statuses", ...STATUS_LABELS },
          value: model.status,
          onPick: (value) => FeaturesMessage.PickedStatus({ value }),
        },
        sort: {
          labels: SORT_LABELS,
          value: model.sortBy,
          onPick: (value) => FeaturesMessage.PickedSort({ value }),
        },
        sortOrder: model.sortOrder,
        onToggleSortOrder: FeaturesMessage.ToggledSortOrder(),
      }),
      h.div
        .class("grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]")
        .children(
        h.div.class("space-y-4").children(
          ListView(h, h.queries.features, {
            emptyTitle: filtered ? "No features match" : "No features yet",
            emptyDescription: filtered
              ? "Try another search or status."
              : "Create the first feature request to start prioritizing work.",
            onPage: (cursor) => FeaturesMessage.ChangedPage({ cursor }),
            render: (features) =>
              h.div.class("space-y-3").children(
                features.map((feature) => {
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
                          }).children(STATUS_LABELS[feature.status]),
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
                            ChoiceSelect(h, {
                              size: "sm",
                              label: `Status for ${feature.title}`,
                              labels: STATUS_LABELS,
                              value: feature.status,
                              onPick: (status) =>
                                FeaturesMessage.ChangedFeatureStatus({
                                  id: feature.id,
                                  status,
                                }),
                            }),
                          )
                        : undefined,
                    );
                }),
              ),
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
