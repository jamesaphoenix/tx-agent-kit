// Server-only internal feedback tables (signed email responses, Stripe cancellation details, triage state).
// Never import this module from browser-safe /api contracts or apps/web.
import {
  index,
  integer,
  primaryKey,
  table,
  text,
  uniqueIndex,
} from "@tx-agent-kit/runtime/schema";

export const feedbackEmailResponses = table(
  "feedback_email_responses",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    email: text("email"),
    source: text("source", {
      enum: ["trial_exit", "cancellation", "check_in"],
    })
      .notNull()
      .default("trial_exit"),
    reason: text("reason").notNull(),
    details: text("details"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("feedback_email_responses_user_source_uidx").on(
      t.userId,
      t.source,
    ),
    index("feedback_email_responses_created_at_idx").on(t.createdAt),
  ],
);

export const feedbackCancellationDetails = table(
  "feedback_cancellation_details",
  {
    id: text("id").primaryKey(),
    stripeSubscriptionId: text("stripe_subscription_id").notNull().unique(),
    userId: text("user_id"),
    organizationId: text("organization_id").notNull(),
    reason: text("reason"),
    feedback: text("feedback"),
    comment: text("comment"),
    canceledAt: integer("canceled_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("feedback_cancellation_details_org_idx").on(t.organizationId),
    index("feedback_cancellation_details_created_at_idx").on(t.createdAt),
  ],
);

export const feedbackTriageStates = table(
  "feedback_triage_states",
  {
    source: text("source", {
      enum: ["feature_request", "support_report", "email_exit", "stripe_cancel"],
    }).notNull(),
    itemId: text("item_id").notNull(),
    status: text("status", {
      enum: ["new", "reviewed", "resolved", "ignored"],
    })
      .notNull()
      .default("new"),
    triageNote: text("triage_note"),
    linearIssueUrl: text("linear_issue_url"),
    updatedBy: text("updated_by"),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.source, t.itemId] })],
);

export const internalControlTables = {
  feedbackEmailResponses,
  feedbackCancellationDetails,
  feedbackTriageStates,
};
