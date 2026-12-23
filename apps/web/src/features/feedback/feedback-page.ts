import { FeedbackSchema } from "@tx-agent-kit/application/api";
import { Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CommandFormView } from "@/components/shared/command-form";
import { PublicShell } from "@/components/shared/public-shell";
import {
  ChoiceSelect,
  ListView,
  SEARCH_PAUSE,
  searchFilter,
} from "@/components/shared/query-view";
import { PageHeader, SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { Textarea } from "@/components/ui/textarea";
import { SessionQuery } from "@/features/auth/queries";
import { formatErrorMessage } from "@/lib/errors";
import { Icon } from "@/lib/icon";
import { ChevronUpIcon } from "@/lib/icons";
import { AppRoute } from "@/lib/routes";
import {
  CommentFeedbackCommand,
  CreateFeedbackCommand,
  FeedbackAccessQuery,
  FeedbackCommentsQuery,
  FeedbackQuery,
  SetFeedbackStatusCommand,
  VoteFeedbackCommand,
} from "./queries";

const FeedbackStatusSchema = FeedbackSchema.fields.status;
const ROADMAP_STATUSES = ["planned", "in_progress", "done"] as const;

const FEEDBACK_STATUS_LABELS: Record<typeof FeedbackStatusSchema.Type, string> = {
  open: "Open",
  planned: "Planned",
  in_progress: "In progress",
  done: "Done",
  declined: "Declined",
};

const FeedbackMessage = UiSchema.TaggedEnum({
  UpdatedSearch: { value: Schema.String },
  ChangedPage: { cursor: Schema.String },
  ToggledComments: { id: Schema.String },
  ChangedCommentsPage: { cursor: Schema.String },
  UpdatedTitle: { value: Schema.String },
  UpdatedDescription: { value: Schema.String },
  UpdatedComment: { value: Schema.String },
  SubmittedFeedback: {},
  SubmittedComment: { feedbackId: Schema.String },
  ClickedVote: { id: Schema.String },
  ChangedStatus: { id: Schema.String, status: FeedbackStatusSchema },
  ActionSucceeded: { text: Schema.String, resetFeedback: Schema.Boolean, resetComment: Schema.Boolean },
  FormFailed: { message: Schema.String },
  ActionFailed: { message: Schema.String },
});

export const FeedbackPage = Html.component({
  name: "FeedbackPage",
  props: Schema.Struct({
    roadmap: Schema.Boolean,
    embedded: Schema.Boolean,
  }),
  model: Schema.Struct({
    search: Schema.String,
    cursor: Schema.optional(Schema.String),
    selectedId: Schema.NullOr(Schema.String),
    commentsCursor: Schema.optional(Schema.String),
    title: Schema.String,
    description: Schema.String,
    commentBody: Schema.String,
    submitting: Schema.Boolean,
    formError: Schema.String,
  }),
  message: FeedbackMessage,
  reads: {
    toast: { provider: ToastProvider, optional: true },
  },
  queries: {
    list: {
      query: FeedbackQuery,
      debounce: SEARCH_PAUSE,
      args: ({ props, model }) => ({
        query: {
          cursor: model.cursor,
          filters: {
            status: props.roadmap ? { in: ROADMAP_STATUSES } : undefined,
            title: searchFilter(model.search),
          },
        },
      }),
    },
    session: { query: SessionQuery, args: () => ({}) },
    access: {
      query: FeedbackAccessQuery,
      args: ({ queries }) =>
        queries.session._tag === "Success" && queries.session.value !== null
          ? {}
          : undefined,
    },
    comments: {
      query: FeedbackCommentsQuery,
      args: ({ model }) =>
        model.selectedId !== null
          ? {
              params: { id: model.selectedId },
              query: { limit: 100, cursor: model.commentsCursor },
            }
          : undefined,
    },
  },
}).make({
  init: () => ({
    search: "",
    selectedId: null,
    title: "",
    description: "",
    commentBody: "",
    submitting: false,
    formError: "",
  }),
  head: ({ props }) => [
    Head.title(props.roadmap ? "Product roadmap" : "Product feedback"),
  ],
  update: ($, message) =>
    FeedbackMessage.match(message, {
      // A cursor belongs to one search, so each change starts at the first page.
      UpdatedSearch: ({ value }) => $.evolve({ search: value, cursor: undefined }),
      ChangedPage: ({ cursor }) => $.evolve({ cursor }),
      ToggledComments: ({ id }) =>
        $.evolve({
          selectedId: $.model.selectedId === id ? null : id,
          commentsCursor: undefined,
          commentBody: "",
        }),
      ChangedCommentsPage: ({ cursor }) => $.evolve({ commentsCursor: cursor }),
      UpdatedTitle: ({ value }) => $.evolve({ title: value, formError: "" }),
      UpdatedDescription: ({ value }) =>
        $.evolve({ description: value, formError: "" }),
      UpdatedComment: ({ value }) => $.evolve({ commentBody: value }),
      SubmittedFeedback: () => {
        const title = $.model.title.trim();
        if (!title) {
          return $.evolve({ formError: "Feedback title is required." });
        }
        return $.evolve({ submitting: true, formError: "" }).run(
          CreateFeedbackCommand.make({
            payload: { title, description: $.model.description.trim() },
          }).pipe(
            Command.match({
              onSuccess: () =>
                FeedbackMessage.ActionSucceeded({
                  text: "Idea submitted.",
                  resetFeedback: true,
                  resetComment: false,
                }),
              onFailure: (err) =>
                FeedbackMessage.FormFailed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        );
      },
      SubmittedComment: ({ feedbackId }) => {
        const body = $.model.commentBody.trim();
        if (!body) return $.model;
        return $.evolve({ submitting: true }).run(
          CommentFeedbackCommand.make({
            params: { id: feedbackId },
            payload: { body },
          }).pipe(
            Command.match({
              onSuccess: () =>
                FeedbackMessage.ActionSucceeded({
                  text: "Comment added.",
                  resetFeedback: false,
                  resetComment: true,
                }),
              onFailure: (err) =>
                FeedbackMessage.ActionFailed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        );
      },
      ClickedVote: ({ id }) =>
        $.run(
          VoteFeedbackCommand.make({ params: { id } }).pipe(
            Command.match({
              onSuccess: () =>
                FeedbackMessage.ActionSucceeded({
                  text: "Vote saved.",
                  resetFeedback: false,
                  resetComment: false,
                }),
              onFailure: (err) =>
                FeedbackMessage.ActionFailed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        ),
      ChangedStatus: ({ id, status }) =>
        $.run(
          SetFeedbackStatusCommand.make({
            params: { id },
            payload: { status },
          }).pipe(
            Command.match({
              onSuccess: () =>
                FeedbackMessage.ActionSucceeded({
                  text: "Status updated.",
                  resetFeedback: false,
                  resetComment: false,
                }),
              onFailure: (err) =>
                FeedbackMessage.ActionFailed({
                  message: formatErrorMessage(err),
                }),
            }),
          ),
        ),
      ActionSucceeded: ({ text, resetFeedback, resetComment }) =>
        $.send(
          ToastProvider,
          toast.success({ id: `feedback-${text}`, title: text }),
        ).evolve({
          submitting: false,
          formError: "",
          ...(resetFeedback ? { title: "", description: "", cursor: undefined } : {}),
          ...(resetComment ? { commentBody: "" } : {}),
        }),
      FormFailed: ({ message: formError }) =>
        $.evolve({ submitting: false, formError }),
      ActionFailed: ({ message: description }) =>
        $.send(
          ToastProvider,
          toast.error({
            id: "feedback-error",
            title: "Feedback request failed",
            description,
          }),
        ).evolve({ submitting: false }),
    }),
  view: (h, model) => {
    const authed =
      h.queries.session._tag === "Success" && h.queries.session.value !== null;
    const canModerate =
      h.queries.access !== undefined &&
      h.queries.access._tag === "Success" &&
      h.queries.access.value.canModerate;
    const empty =
      model.search.trim() !== ""
        ? {
            emptyTitle: "No matching ideas",
            emptyDescription: "Try a broader search term or clear the filter.",
          }
        : h.props.roadmap
          ? {
              emptyTitle: "No roadmap items published yet",
              emptyDescription:
                "Ideas move to the roadmap once planned or in progress. Browse open feedback to upvote requests.",
              emptyAction: h.a
                .class(buttonVariants({ variant: "outline", size: "sm" }))
                .attr("href", AppRoute.PublicFeedback.href())
                .children("Browse all feedback"),
            }
          : {
              emptyTitle: "No feedback yet",
              emptyDescription: "No ideas yet. Be the first to suggest an improvement.",
            };

    const body = h.section
      .class(
        h.props.embedded
          ? "space-y-6 px-5 pb-8 md:px-7"
          : "mx-auto max-w-6xl space-y-6 px-6 py-12",
      )
      .children(
        PageHeader(h, {
          eyebrow: h.props.roadmap ? "Product roadmap" : "Community",
          title: h.props.roadmap ? "Product roadmap" : "Product feedback",
          description: h.props.roadmap
            ? "Follow planned improvements, active work, and shipped releases."
            : "Suggest improvements, vote, and follow progress.",
          actions: h.div.class("flex flex-wrap items-center gap-3").children(
            !h.props.embedded
              ? h.a
                  .class(buttonVariants({ variant: "secondary", size: "sm" }))
                  .attr(
                    "href",
                    h.props.roadmap
                      ? AppRoute.PublicFeedback.href()
                      : AppRoute.Roadmap.href(),
                  )
                  .children(h.props.roadmap ? "All feedback" : "View roadmap")
              : undefined,
            Input(h, {
              props: { value: model.search },
              onUpdate: ({ value }) => FeedbackMessage.UpdatedSearch({ value }),
              class: "w-full sm:w-64",
            }).attrs({
              "aria-label": "Search feedback",
              placeholder: "Search ideas by title...",
            }),
          ),
        }),
        h.div
          .class("grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_320px]")
          .children(
          h.div.class("space-y-3").children(
            ListView(h, h.queries.list, {
              ...empty,
              onPage: (cursor) => FeedbackMessage.ChangedPage({ cursor }),
              render: (items) =>
                h.div.class("space-y-3").children(
                  items.map((item) =>
                    Card(h, { class: "gap-3 p-5" })
                      .key(item.id)
                      .children(
                        h.div.class("flex items-start gap-3").children(
                          Button(h, {
                            variant: "secondary",
                            size: "sm",
                            class: "shrink-0",
                            props: { disabled: !authed },
                            onPress: FeedbackMessage.ClickedVote({
                              id: item.id,
                            }),
                          })
                            .attr("aria-label", `Vote for ${item.title}`)
                            .children(
                              Icon(h, ChevronUpIcon, { class: "size-3.5" }),
                              h.span
                                .class("tabular-nums")
                                .children(String(item.voteCount)),
                            ),
                          h.h2
                            .class("min-w-0 flex-1 pt-0.5 text-sm font-semibold leading-snug")
                            .children(item.title),
                          Badge(h, {
                            variant: "secondary",
                            class: "shrink-0",
                          }).children(FEEDBACK_STATUS_LABELS[item.status]),
                        ),
                        h.p
                          .class(
                            "whitespace-pre-wrap text-sm text-muted-foreground",
                          )
                          .children(item.description),
                        h.div.class("flex flex-wrap items-center gap-3").children(
                          Button(h, {
                            variant: "ghost",
                            size: "sm",
                            onPress: FeedbackMessage.ToggledComments({
                              id: item.id,
                            }),
                          }).children("Comments"),
                          canModerate
                            ? ChoiceSelect(h, {
                                size: "sm",
                                label: `Status of ${item.title}`,
                                labels: FEEDBACK_STATUS_LABELS,
                                value: item.status,
                                onPick: (status) =>
                                  FeedbackMessage.ChangedStatus({
                                    id: item.id,
                                    status,
                                  }),
                              })
                            : undefined,
                        ),
                        model.selectedId === item.id
                          ? h.div
                              .class("space-y-3 border-t border-border pt-3")
                              .children(
                                h.queries.comments !== undefined
                                  ? ListView(h, h.queries.comments, {
                                      emptyTitle: "No comments yet",
                                      onPage: (cursor) =>
                                        FeedbackMessage.ChangedCommentsPage({ cursor }),
                                      render: (cmts) =>
                                        h.div.class("space-y-2").children(
                                          cmts.map((c) =>
                                            h.p
                                              .key(c.id)
                                              .class(
                                                "whitespace-pre-wrap text-sm",
                                              )
                                              .children(c.body),
                                          ),
                                        ),
                                    })
                                  : undefined,
                                authed
                                  ? CommandFormView(
                                      h,
                                      {
                                        submitting: model.submitting,
                                        submitLabel: "Add comment",
                                        onSubmit:
                                          FeedbackMessage.SubmittedComment({
                                            feedbackId: item.id,
                                          }),
                                      },
                                      Textarea(h, {
                                        props: {
                                          value: model.commentBody,
                                          disabled: model.submitting,
                                        },
                                        onUpdate: ({ value }) =>
                                          FeedbackMessage.UpdatedComment({
                                            value,
                                          }),
                                      }).attrs({
                                        "aria-label": "Comment",
                                        placeholder: "Add a comment...",
                                      }),
                                    )
                                  : undefined,
                              )
                          : undefined,
                      ),
                  ),
                ),
            }),
          ),
          h.aside.class("lg:sticky lg:top-6").children(
            authed
              ? SectionCard(
                  h,
                  {
                    title: "Submit feedback",
                    description: "Share an improvement with the team.",
                  },
                  CommandFormView(
                    h,
                    {
                      submitting: model.submitting,
                      submitLabel: "Submit feedback",
                      submittingLabel: "Submitting...",
                      error: model.formError,
                      onSubmit: FeedbackMessage.SubmittedFeedback(),
                    },
                    Field(h).children(
                      FieldLabel(h)
                        .attr("for", "feedback-title")
                        .children("Title"),
                      Input(h, {
                        props: { value: model.title, disabled: model.submitting },
                        onUpdate: ({ value }) =>
                          FeedbackMessage.UpdatedTitle({ value }),
                      }).attrs({
                        id: "feedback-title",
                        "aria-label": "Feedback title",
                        placeholder: "A short title",
                      }),
                    ),
                    Field(h).children(
                      FieldLabel(h)
                        .attr("for", "feedback-description")
                        .children("Description"),
                      Textarea(h, {
                        props: {
                          value: model.description,
                          disabled: model.submitting,
                        },
                        onUpdate: ({ value }) =>
                          FeedbackMessage.UpdatedDescription({ value }),
                      }).attrs({
                        id: "feedback-description",
                        "aria-label": "Feedback description",
                        placeholder: "Tell us more",
                      }),
                    ),
                  ),
                )
              : Card(h, { class: "gap-3 p-5" }).children(
                  h.p
                    .class("text-sm text-muted-foreground")
                    .children("Sign in to suggest ideas, comment and vote."),
                  h.a
                    .class(buttonVariants())
                    .attr(
                      "href",
                      AppRoute.SignIn.href({
                        search: { returnTo: "/feedback" },
                      }),
                    )
                    .children("Sign in"),
                ),
          ),
        ),
      );

    return h.props.embedded ? body : PublicShell(h, {}, body);
  },
});
