
CREATE TABLE "audit_log" (
	"id" text PRIMARY KEY,
	"tenant_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"resource_id" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" text PRIMARY KEY,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"title" text NOT NULL,
	"read_at" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automation_runs" (
	"id" text PRIMARY KEY,
	"tenant_id" text NOT NULL,
	"automation_id" text NOT NULL,
	"status" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automations" (
	"id" text PRIMARY KEY,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"action" text NOT NULL,
	"interval_ms" bigint NOT NULL,
	"next_run_at" bigint NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credit_accounts" (
	"tenant_id" text PRIMARY KEY,
	"balance" bigint DEFAULT 0 NOT NULL,
	"frozen" boolean DEFAULT false NOT NULL,
	"spend_cap" bigint,
	"created_at" bigint NOT NULL,
	CONSTRAINT "credit_balance_nonnegative" CHECK ("balance" >= 0)
);
--> statement-breakpoint
CREATE TABLE "credit_ledger" (
	"id" text PRIMARY KEY,
	"tenant_id" text NOT NULL,
	"reference" text NOT NULL,
	"amount" bigint NOT NULL,
	"kind" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credit_reservations" (
	"id" text,
	"tenant_id" text,
	"amount" bigint NOT NULL,
	"operation" text NOT NULL,
	"state" text DEFAULT 'held' NOT NULL,
	"expires_at" bigint NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "credit_reservations_pkey" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "reservation_amount_positive" CHECK ("amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "credit_reversals" (
	"id" text PRIMARY KEY,
	"tenant_id" text NOT NULL,
	"purchase_reference" text NOT NULL,
	"entitlement" bigint NOT NULL,
	"debited" bigint NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_records" (
	"id" text PRIMARY KEY,
	"tenant_id" text NOT NULL,
	"reservation_id" text NOT NULL,
	"operation" text NOT NULL,
	"amount" bigint NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "usage_amount_nonnegative" CHECK ("amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "email_campaigns" (
	"id" text PRIMARY KEY,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"trigger" text NOT NULL,
	"steps" jsonb NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "email_preferences" (
	"id" text PRIMARY KEY,
	"tenant_id" text NOT NULL,
	"recipient" text NOT NULL,
	"unsubscribed_at" bigint,
	"token" text NOT NULL UNIQUE
);
--> statement-breakpoint
CREATE TABLE "email_sends" (
	"id" text PRIMARY KEY,
	"tenant_id" text NOT NULL,
	"recipient" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"provider_id" text,
	"created_at" bigint NOT NULL,
	"sent_at" bigint
);
--> statement-breakpoint
CREATE TABLE "email_enrollments" (
	"id" text PRIMARY KEY,
	"tenant_id" text NOT NULL,
	"campaign_id" text NOT NULL,
	"recipient" text NOT NULL,
	"step" bigint DEFAULT 0 NOT NULL,
	"next_step_at" bigint NOT NULL,
	"completed_at" bigint
);
--> statement-breakpoint
CREATE TABLE "feature_requests" (
	"id" text PRIMARY KEY,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "feature_status_valid" CHECK ("status" in ('planned','in_progress','done','open')),
	CONSTRAINT "feature_title_valid" CHECK (length(trim("title")) between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "feature_votes" (
	"id" text PRIMARY KEY,
	"tenant_id" text NOT NULL,
	"feature_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "domain_events" (
	"id" text PRIMARY KEY,
	"tenant_id" text NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" bigint NOT NULL,
	"published_at" bigint
);
--> statement-breakpoint
CREATE INDEX "audit_tenant_idx" ON "audit_log" ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_tenant_user_idx" ON "notifications" ("tenant_id","user_id");--> statement-breakpoint
CREATE INDEX "automation_due" ON "automations" ("tenant_id","enabled","next_run_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_tenant_reference_idx" ON "credit_ledger" ("tenant_id","reference");--> statement-breakpoint
CREATE INDEX "ledger_tenant_time_idx" ON "credit_ledger" ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "reservation_tenant_expiry_idx" ON "credit_reservations" ("tenant_id","state","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "usage_tenant_reservation_idx" ON "usage_records" ("tenant_id","reservation_id");--> statement-breakpoint
CREATE INDEX "usage_tenant_time_idx" ON "usage_records" ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "campaign_tenant_trigger_idx" ON "email_campaigns" ("tenant_id","trigger");--> statement-breakpoint
CREATE UNIQUE INDEX "preference_tenant_email_idx" ON "email_preferences" ("tenant_id","recipient");--> statement-breakpoint
CREATE INDEX "email_tenant_status_idx" ON "email_sends" ("tenant_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "enrollment_unique_idx" ON "email_enrollments" ("tenant_id","campaign_id","recipient");--> statement-breakpoint
CREATE INDEX "enrollment_due_idx" ON "email_enrollments" ("tenant_id","completed_at","next_step_at");--> statement-breakpoint
CREATE INDEX "features_tenant_idx" ON "feature_requests" ("tenant_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "features_tenant_id_idx" ON "feature_requests" ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "feature_vote_unique" ON "feature_votes" ("tenant_id","feature_id","user_id");--> statement-breakpoint
CREATE INDEX "outbox_pending_idx" ON "domain_events" ("published_at","created_at");--> statement-breakpoint
CREATE INDEX "outbox_tenant_idx" ON "domain_events" ("tenant_id");--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_tenant_id_credit_accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "credit_accounts"("tenant_id");--> statement-breakpoint
ALTER TABLE "credit_reservations" ADD CONSTRAINT "credit_reservations_tenant_id_credit_accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "credit_accounts"("tenant_id");
-- Lock each tenant account before checking financial limits. Transactions use SERIALIZABLE.
CREATE OR REPLACE FUNCTION credit_ledger_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account credit_accounts%ROWTYPE;
BEGIN
  SELECT * INTO account FROM credit_accounts WHERE tenant_id = NEW.tenant_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM credit_ledger WHERE tenant_id = NEW.tenant_id AND reference = NEW.reference) THEN RETURN NULL; END IF;
  IF NEW.amount < 0 AND NEW.kind <> 'refund' AND account.frozen THEN RAISE EXCEPTION 'account frozen'; END IF;
  IF account.balance + NEW.amount < 0 THEN RAISE EXCEPTION 'insufficient credits'; END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS ledger_guard ON credit_ledger;
CREATE TRIGGER ledger_guard BEFORE INSERT ON credit_ledger FOR EACH ROW EXECUTE FUNCTION credit_ledger_guard();
CREATE OR REPLACE FUNCTION credit_ledger_balance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN UPDATE credit_accounts SET balance = balance + NEW.amount WHERE tenant_id = NEW.tenant_id; RETURN NEW; END; $$;
DROP TRIGGER IF EXISTS ledger_balance ON credit_ledger;
CREATE TRIGGER ledger_balance AFTER INSERT ON credit_ledger FOR EACH ROW EXECUTE FUNCTION credit_ledger_balance();
CREATE OR REPLACE FUNCTION credit_reservation_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account credit_accounts%ROWTYPE; month_start bigint;
BEGIN
  SELECT * INTO account FROM credit_accounts WHERE tenant_id = NEW.tenant_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM credit_reservations WHERE id = NEW.id AND tenant_id = NEW.tenant_id) THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM credit_ledger WHERE tenant_id = NEW.tenant_id AND reference = 'reserve:' || NEW.id AND amount = -NEW.amount) THEN RAISE EXCEPTION 'reservation requires ledger debit'; END IF;
  month_start := (extract(epoch FROM date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') * 1000)::bigint;
  IF account.spend_cap IS NOT NULL AND
    COALESCE((SELECT SUM(amount) FROM usage_records WHERE tenant_id = NEW.tenant_id AND created_at >= month_start), 0) +
    COALESCE((SELECT SUM(amount) FROM credit_reservations WHERE tenant_id = NEW.tenant_id AND state = 'held'), 0) + NEW.amount > account.spend_cap
    THEN RAISE EXCEPTION 'spend cap exceeded'; END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS reservation_cap ON credit_reservations;
CREATE TRIGGER reservation_cap BEFORE INSERT ON credit_reservations FOR EACH ROW EXECUTE FUNCTION credit_reservation_cap();
CREATE OR REPLACE FUNCTION credit_usage_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account credit_accounts%ROWTYPE; month_start bigint;
BEGIN
  SELECT * INTO account FROM credit_accounts WHERE tenant_id = NEW.tenant_id FOR UPDATE;
  month_start := (extract(epoch FROM date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') * 1000)::bigint;
  IF account.spend_cap IS NOT NULL AND
    COALESCE((SELECT SUM(amount) FROM usage_records WHERE tenant_id = NEW.tenant_id AND created_at >= month_start), 0) +
    COALESCE((SELECT SUM(amount) FROM credit_reservations WHERE tenant_id = NEW.tenant_id AND state = 'held' AND id <> NEW.reservation_id), 0) + NEW.amount > account.spend_cap
    THEN RAISE EXCEPTION 'spend cap exceeded'; END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS usage_cap ON usage_records;
CREATE TRIGGER usage_cap BEFORE INSERT ON usage_records FOR EACH ROW EXECUTE FUNCTION credit_usage_cap();
CREATE OR REPLACE FUNCTION immutable_credit_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'immutable financial history'; END; $$;
DROP TRIGGER IF EXISTS ledger_no_update ON credit_ledger;
CREATE TRIGGER ledger_no_update BEFORE UPDATE OR DELETE ON credit_ledger FOR EACH ROW EXECUTE FUNCTION immutable_credit_record();
DROP TRIGGER IF EXISTS usage_no_update ON usage_records;
CREATE TRIGGER usage_no_update BEFORE UPDATE OR DELETE ON usage_records FOR EACH ROW EXECUTE FUNCTION immutable_credit_record();
DROP TRIGGER IF EXISTS reversals_no_update ON credit_reversals;
CREATE TRIGGER reversals_no_update BEFORE UPDATE OR DELETE ON credit_reversals FOR EACH ROW EXECUTE FUNCTION immutable_credit_record();
