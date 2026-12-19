import { Schema } from "effect";
import { defineListQuery, Filter } from "@tx-agent-kit/query";
import { AppHttpErrors } from "@tx-agent-kit/runtime/errors";

export const FeedbackStatusSchema = Schema.Literals([
  "open",
  "planned",
  "in_progress",
  "done",
  "declined",
]);

export const FeedbackSchema = Schema.Struct({
  id: Schema.String,
  userId: Schema.String,
  title: Schema.String,
  description: Schema.String,
  status: FeedbackStatusSchema,
  createdAt: Schema.Int,
  voteCount: Schema.Finite,
});
export type FeedbackRecord = typeof FeedbackSchema.Type;

export const CreateFeedback = Schema.Struct({
  title: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(200)),
  ),
  description: Schema.String.pipe(Schema.check(Schema.isMaxLength(10000))),
});

export const FeedbackCommentSchema = Schema.Struct({
  id: Schema.String,
  requestId: Schema.String,
  userId: Schema.String,
  body: Schema.String,
  createdAt: Schema.Int,
});
export type FeedbackCommentRecord = typeof FeedbackCommentSchema.Type;

/** Transitional aliases for Wave 1 compatibility. */
export const Feedback = FeedbackSchema;
export const FeedbackComment = FeedbackCommentSchema;

export const FeedbackListQuery = defineListQuery({
  name: "feedback.requests",
  defaultSort: { field: "createdAt", order: "desc" },
  sortable: ["createdAt", "title", "status", "id"],
  filters: {
    status: Filter.enum(["open", "planned", "in_progress", "done", "declined"]),
    title: Filter.text(),
    userId: Filter.text(),
  },
});

export const FeedbackPageSchema = FeedbackListQuery.PageSchema(FeedbackSchema);

export const FeedbackErrors = AppHttpErrors;
