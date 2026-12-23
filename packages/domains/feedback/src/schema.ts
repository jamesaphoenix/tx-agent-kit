import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  table,
  text,
  uniqueIndex,
} from "@tx-agent-kit/runtime/schema";

export const feedbackRequests = table(
  "feedback_requests",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    status: text("status", {
      enum: ["open", "planned", "in_progress", "done", "declined"],
    })
      .notNull()
      .default("open"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    check("feedback_title", sql`length(trim(${t.title})) between 1 and 200`),
    index("feedback_requests_created_at_idx").on(t.createdAt),
  ],
);

export const feedbackVotes = table(
  "feedback_votes",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id")
      .notNull()
      .references(() => feedbackRequests.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("feedback_vote_once").on(t.requestId, t.userId)],
);

export const feedbackComments = table(
  "feedback_comments",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id")
      .notNull()
      .references(() => feedbackRequests.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    body: text("body").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("feedback_comments_request_time_idx").on(t.requestId, t.createdAt),
  ],
);

export const feedbackReports = table(
  "feedback_reports",
  {
    id: text("id").primaryKey(),
    category: text("category", {
      enum: ["bug", "feedback", "feature_request"],
    })
      .notNull()
      .default("feedback"),
    message: text("message").notNull(),
    route: text("route"),
    viewport: text("viewport"),
    posthogReplayUrl: text("posthog_replay_url"),
    actorEmail: text("actor_email"),
    actorName: text("actor_name"),
    userId: text("user_id"),
    status: text("status", {
      enum: ["new", "reviewed", "resolved", "ignored"],
    })
      .notNull()
      .default("new"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    check(
      "feedback_report_message",
      sql`length(trim(${t.message})) between 1 and 5000`,
    ),
    index("feedback_reports_created_at_idx").on(t.createdAt),
  ],
);

export const feedbackRatings = table(
  "feedback_ratings",
  {
    id: text("id").primaryKey(),
    surface: text("surface").notNull(),
    targetKey: text("target_key").notNull(),
    userId: text("user_id").notNull(),
    rating: integer("rating").notNull(),
    reasonTag: text("reason_tag"),
    note: text("note"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("feedback_ratings_surface_target_user_uidx").on(
      t.surface,
      t.targetKey,
      t.userId,
    ),
    check("feedback_rating_bounds", sql`${t.rating} between 1 and 5`),
    index("feedback_ratings_updated_at_idx").on(t.updatedAt),
  ],
);

export const controlTables = {
  feedbackRequests,
  feedbackVotes,
  feedbackComments,
  feedbackReports,
  feedbackRatings,
};
