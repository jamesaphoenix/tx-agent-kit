CREATE TABLE "feedback_cancellation_details" (
	"id" text PRIMARY KEY,
	"stripe_subscription_id" text NOT NULL UNIQUE,
	"user_id" text,
	"organization_id" text NOT NULL,
	"reason" text,
	"feedback" text,
	"comment" text,
	"canceled_at" bigint,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feedback_email_responses" (
	"id" text PRIMARY KEY,
	"user_id" text NOT NULL,
	"email" text,
	"source" text DEFAULT 'trial_exit' NOT NULL,
	"reason" text NOT NULL,
	"details" text,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feedback_triage_states" (
	"source" text,
	"item_id" text,
	"status" text DEFAULT 'new' NOT NULL,
	"triage_note" text,
	"linear_issue_url" text,
	"updated_by" text,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "feedback_triage_states_pkey" PRIMARY KEY("source","item_id")
);
--> statement-breakpoint
CREATE TABLE "feedback_ratings" (
	"id" text PRIMARY KEY,
	"surface" text NOT NULL,
	"target_key" text NOT NULL,
	"user_id" text NOT NULL,
	"rating" bigint NOT NULL,
	"reason_tag" text,
	"note" text,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "feedback_rating_bounds" CHECK ("rating" between 1 and 5)
);
--> statement-breakpoint
CREATE TABLE "feedback_reports" (
	"id" text PRIMARY KEY,
	"category" text DEFAULT 'feedback' NOT NULL,
	"message" text NOT NULL,
	"route" text,
	"viewport" text,
	"posthog_replay_url" text,
	"actor_email" text,
	"actor_name" text,
	"user_id" text,
	"status" text DEFAULT 'new' NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "feedback_report_message" CHECK (length(trim("message")) between 1 and 5000)
);
--> statement-breakpoint
DROP TABLE IF EXISTS "system_settings";--> statement-breakpoint
CREATE INDEX "feedback_cancellation_details_org_idx" ON "feedback_cancellation_details" ("organization_id");--> statement-breakpoint
CREATE INDEX "feedback_cancellation_details_created_at_idx" ON "feedback_cancellation_details" ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "feedback_email_responses_user_source_uidx" ON "feedback_email_responses" ("user_id","source");--> statement-breakpoint
CREATE INDEX "feedback_email_responses_created_at_idx" ON "feedback_email_responses" ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "feedback_ratings_surface_target_user_uidx" ON "feedback_ratings" ("surface","target_key","user_id");--> statement-breakpoint
CREATE INDEX "feedback_ratings_created_at_idx" ON "feedback_ratings" ("created_at");--> statement-breakpoint
CREATE INDEX "feedback_reports_created_at_idx" ON "feedback_reports" ("created_at");--> statement-breakpoint
CREATE INDEX "feedback_reports_status_idx" ON "feedback_reports" ("status");
