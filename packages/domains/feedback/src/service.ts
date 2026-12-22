import {
  ControlDatabase,
  attempt,
  authDatabaseProvider,
  failure,
  required,
} from "@tx-agent-kit/runtime";
import type { ListQueryInput } from "@tx-agent-kit/query";
import { runListQuery, runListQueryFrom } from "@tx-agent-kit/query/drizzle";
import { and, eq, getTableColumns, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import {
  FeedbackCommentListQuery,
  FeedbackListQuery,
  type CreateFeedback,
} from "./api";
import { feedbackComments, feedbackRequests, feedbackVotes } from "./schema";

export class FeedbackService extends Context.Service<FeedbackService>()(
  "@domains/feedback/service/FeedbackService",
  {
    make: Effect.gen(function* () {
      const { client: db } = yield* ControlDatabase;
      const find = (id: string) =>
        attempt(() =>
          db
            .select()
            .from(feedbackRequests)
            .where(eq(feedbackRequests.id, id)),
        ).pipe(
          Effect.flatMap((rows) => required(rows[0], "Feedback not found.")),
        );
      return {
        listPage: (
          input: ListQueryInput<typeof FeedbackListQuery> = {},
        ) =>
          runListQueryFrom(db, feedbackRequests, FeedbackListQuery, input, {
            scopeKey: "public:feedback",
            where: [],
            dialect: authDatabaseProvider,
            from: () =>
              db
                .select({
                  ...getTableColumns(feedbackRequests),
                  voteCount:
                    sql<number>`(select count(*) from feedback_votes where request_id = feedback_requests.id)`.mapWith(
                      Number,
                    ),
                })
                .from(feedbackRequests),
          }).pipe(
            Effect.mapError((err) =>
              err._tag === "QueryError"
                ? failure("invalid", err.message)
                : failure("unavailable", err.message),
            ),
          ),
        create: (userId: string, input: typeof CreateFeedback.Type) =>
          Effect.gen(function* () {
            const [row] = yield* attempt(() =>
              db
                .insert(feedbackRequests)
                .values({
                  id: crypto.randomUUID(),
                  userId,
                  title: input.title.trim(),
                  description: input.description,
                  createdAt: Date.now(),
                })
                .returning(),
            );
            const created = yield* required(
              row,
              "Feedback request was not created.",
            );
            return { ...created, voteCount: 0 };
          }),
        vote: (userId: string, id: string) =>
          Effect.gen(function* () {
            yield* find(id);
            yield* attempt(() =>
              db
                .insert(feedbackVotes)
                .values({
                  id: crypto.randomUUID(),
                  requestId: id,
                  userId,
                  createdAt: Date.now(),
                })
                .onConflictDoNothing(),
            );
            return { ok: true };
          }),
        unvote: (userId: string, id: string) =>
          attempt(() =>
            db
              .delete(feedbackVotes)
              .where(
                and(
                  eq(feedbackVotes.requestId, id),
                  eq(feedbackVotes.userId, userId),
                ),
              ),
          ).pipe(Effect.as({ ok: true })),
        setStatus: (
          id: string,
          status: typeof feedbackRequests.$inferSelect.status,
        ) =>
          Effect.gen(function* () {
            yield* find(id);
            yield* attempt(() =>
              db
                .update(feedbackRequests)
                .set({ status })
                .where(eq(feedbackRequests.id, id)),
            );
            return { ok: true };
          }),
        comment: (userId: string, id: string, body: string) =>
          Effect.gen(function* () {
            yield* find(id);
            const [row] = yield* attempt(() =>
              db
                .insert(feedbackComments)
                .values({
                  id: crypto.randomUUID(),
                  requestId: id,
                  userId,
                  body,
                  createdAt: Date.now(),
                })
                .returning(),
            );
            return yield* required(row, "Comment was not created.");
          }),
        commentsPage: (
          id: string,
          input: ListQueryInput<typeof FeedbackCommentListQuery> = {},
        ) =>
          Effect.gen(function* () {
            yield* find(id);
            return yield* runListQuery(
              db,
              feedbackComments,
              FeedbackCommentListQuery,
              input,
              {
                scopeKey: `request:${id}`,
                where: [eq(feedbackComments.requestId, id)],
                dialect: authDatabaseProvider,
              },
            ).pipe(
              Effect.mapError((err) =>
                err._tag === "QueryError"
                  ? failure("invalid", err.message)
                  : failure("unavailable", err.message),
              ),
            );
          }),
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}
