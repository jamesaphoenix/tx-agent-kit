import {
  ControlDatabase,
  attempt,
  authDatabaseProvider,
  failure,
  required,
} from "@tx-agent-kit/runtime";
import { Filter, type ListQueryInput } from "@tx-agent-kit/query";
import {
  defineTableListQuery,
  runListQueryFrom,
} from "@tx-agent-kit/query/drizzle";
import { and, desc, eq, getTableColumns, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import {
  FeedbackListQuery,
  type CreateFeedback,
  type FeedbackCommentRecord,
  type FeedbackRecord,
} from "./api";
import { feedbackComments, feedbackRequests, feedbackVotes } from "./schema";

type CheckDtoParity<Dto, Row extends Dto> = [
  keyof Row extends keyof Dto ? true : never,
  keyof Dto extends keyof Row ? true : never,
];
const _feedbackDtoParity: [
  CheckDtoParity<
    FeedbackRecord,
    typeof feedbackRequests.$inferSelect & { voteCount: number }
  >,
  CheckDtoParity<FeedbackCommentRecord, typeof feedbackComments.$inferSelect>,
] = [
  [true, true],
  [true, true],
];
void _feedbackDtoParity;

const FeedbackTableQuery = defineTableListQuery(feedbackRequests, {
  name: FeedbackListQuery.name,
  id: feedbackRequests.id,
  defaultSort: FeedbackListQuery.defaultSort,
  sortable: {
    createdAt: feedbackRequests.createdAt,
    title: feedbackRequests.title,
    status: feedbackRequests.status,
    id: feedbackRequests.id,
  },
  filters: {
    status: {
      column: feedbackRequests.status,
      filter: Filter.enum(["open", "planned", "in_progress", "done", "declined"]),
    },
    title: { column: feedbackRequests.title, filter: Filter.text() },
    userId: { column: feedbackRequests.userId, filter: Filter.text() },
  },
});

export class FeedbackService extends Context.Service<FeedbackService>()(
  "@tx-agent-kit/feedback/service/FeedbackService",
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
        list: () =>
          attempt(() =>
            db
              .select({
                ...getTableColumns(feedbackRequests),
                voteCount:
                  sql<number>`(select count(*) from feedback_votes where request_id = feedback_requests.id)`.mapWith(
                    Number,
                  ),
              })
              .from(feedbackRequests)
              .orderBy(desc(feedbackRequests.createdAt))
              .limit(100),
          ),
        listPage: (
          input: ListQueryInput<typeof FeedbackListQuery> = {},
        ) =>
          runListQueryFrom(db, feedbackRequests, FeedbackTableQuery, input, {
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
        comments: (id: string) =>
          Effect.gen(function* () {
            yield* find(id);
            return yield* attempt(() =>
              db
                .select()
                .from(feedbackComments)
                .where(eq(feedbackComments.requestId, id))
                .limit(100),
            );
          }),
      };
    }),
  },
) {
  static readonly Live = Layer.effect(this, this.make);
}
