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
CREATE TABLE "budget_fundings" (
	"tenant_id" text,
	"reservation_id" text,
	"job_id" text NOT NULL,
	"amount" bigint NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "budget_fundings_pkey" PRIMARY KEY("tenant_id","reservation_id")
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
CREATE TABLE "budget_requests" (
	"tenant_id" text,
	"id" text,
	"job_id" text NOT NULL,
	"expected_revision" bigint NOT NULL,
	"requested_budget_credits" bigint NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"approved_budget_credits" bigint,
	"decided_by" text,
	"created_at" bigint NOT NULL,
	"decided_at" bigint,
	CONSTRAINT "budget_requests_pkey" PRIMARY KEY("tenant_id","id")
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
CREATE TABLE "job_budgets" (
	"tenant_id" text,
	"job_id" text,
	"limit_credits" bigint NOT NULL,
	"spent_credits" bigint DEFAULT 0 NOT NULL,
	"allocated_credits" bigint DEFAULT 0 NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"policy" jsonb NOT NULL,
	"deadline_at" bigint NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "job_budgets_pkey" PRIMARY KEY("tenant_id","job_id"),
	CONSTRAINT "budget_bounds" CHECK ("limit_credits" > 0 AND "spent_credits" >= 0 AND "allocated_credits" >= 0 AND "spent_credits" + "allocated_credits" <= "limit_credits")
);
--> statement-breakpoint
CREATE TABLE "metered_actions" (
	"tenant_id" text,
	"job_id" text,
	"action_id" text,
	"operation" text NOT NULL,
	"max_credits" bigint NOT NULL,
	"state" text NOT NULL,
	"claim_token" text NOT NULL,
	"actual_credits" bigint,
	"reconciled_by" text,
	"provider_reference" text,
	"provider_cost_usd" text,
	"result" jsonb,
	"created_at" bigint NOT NULL,
	"completed_at" bigint,
	CONSTRAINT "metered_actions_pkey" PRIMARY KEY("tenant_id","job_id","action_id"),
	CONSTRAINT "action_bounds" CHECK ("max_credits" > 0 AND ("actual_credits" IS NULL OR ("actual_credits" >= 0 AND "actual_credits" <= "max_credits")))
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
	"trace_context" jsonb,
	"created_at" bigint NOT NULL,
	"published_at" bigint
);
--> statement-breakpoint
CREATE TABLE "event_deliveries" (
	"id" text PRIMARY KEY,
	"tenant_id" text NOT NULL,
	"event_id" text NOT NULL,
	"consumer" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" bigint DEFAULT 0 NOT NULL,
	"lease_until" bigint,
	"claim_token" text,
	"next_attempt_at" bigint DEFAULT 0 NOT NULL,
	"accepted_at" bigint
);
--> statement-breakpoint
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
CREATE TABLE "email_campaigns" (
	"id" text PRIMARY KEY,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"trigger" text NOT NULL,
	"steps" jsonb NOT NULL,
	"created_at" bigint NOT NULL,
	"cancelled_at" bigint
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
	"transactional" boolean DEFAULT false NOT NULL,
	"provider_id" text,
	"created_at" bigint NOT NULL,
	"sent_at" bigint
);
--> statement-breakpoint
CREATE TABLE "native_jobs" (
	"id" text,
	"tenant_id" text,
	"target" text NOT NULL,
	"kind" text NOT NULL,
	"input" jsonb NOT NULL,
	"status" text NOT NULL,
	"credits" bigint NOT NULL,
	"billing_mode" text DEFAULT 'fixed' NOT NULL,
	"pricing_policy_id" text,
	"checkpoint" jsonb,
	"deadline_at" bigint NOT NULL,
	"result" jsonb,
	"created_at" bigint NOT NULL,
	"completed_at" bigint,
	CONSTRAINT "native_jobs_pkey" PRIMARY KEY("tenant_id","id")
);
--> statement-breakpoint
CREATE INDEX "automation_run_time_idx" ON "automation_runs" ("tenant_id","automation_id","created_at");--> statement-breakpoint
CREATE INDEX "automation_tenant_time_idx" ON "automations" ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "automation_due_idx" ON "automations" ("enabled","next_run_at");--> statement-breakpoint
CREATE INDEX "funding_job_idx" ON "budget_fundings" ("tenant_id","job_id");--> statement-breakpoint
CREATE INDEX "reversal_purchase_idx" ON "credit_reversals" ("tenant_id","purchase_reference");--> statement-breakpoint
CREATE INDEX "budget_request_job_idx" ON "budget_requests" ("tenant_id","job_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_tenant_reference_idx" ON "credit_ledger" ("tenant_id","reference");--> statement-breakpoint
CREATE INDEX "ledger_tenant_time_idx" ON "credit_ledger" ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "reservation_tenant_expiry_idx" ON "credit_reservations" ("tenant_id","state","expires_at");--> statement-breakpoint
CREATE INDEX "reservation_expiry_idx" ON "credit_reservations" ("state","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "usage_tenant_reservation_idx" ON "usage_records" ("tenant_id","reservation_id");--> statement-breakpoint
CREATE INDEX "usage_tenant_time_idx" ON "usage_records" ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "features_tenant_idx" ON "feature_requests" ("tenant_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "features_tenant_id_idx" ON "feature_requests" ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "feature_vote_unique" ON "feature_votes" ("tenant_id","feature_id","user_id");--> statement-breakpoint
CREATE INDEX "outbox_pending_idx" ON "domain_events" ("published_at","created_at");--> statement-breakpoint
CREATE INDEX "outbox_tenant_idx" ON "domain_events" ("tenant_id");--> statement-breakpoint
CREATE INDEX "event_deliveries_event_idx" ON "event_deliveries" ("tenant_id","event_id","consumer");--> statement-breakpoint
CREATE INDEX "event_deliveries_accepted_idx" ON "event_deliveries" ("accepted_at");--> statement-breakpoint
CREATE INDEX "event_deliveries_pending_idx" ON "event_deliveries" ("consumer","status","next_attempt_at","lease_until");--> statement-breakpoint
CREATE INDEX "audit_tenant_idx" ON "audit_log" ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_tenant_user_idx" ON "notifications" ("tenant_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "enrollment_unique_idx" ON "email_enrollments" ("tenant_id","campaign_id","recipient");--> statement-breakpoint
CREATE INDEX "enrollment_due_idx" ON "email_enrollments" ("completed_at","next_step_at");--> statement-breakpoint
CREATE INDEX "campaign_tenant_trigger_idx" ON "email_campaigns" ("tenant_id","trigger");--> statement-breakpoint
CREATE UNIQUE INDEX "preference_tenant_email_idx" ON "email_preferences" ("tenant_id","recipient");--> statement-breakpoint
CREATE INDEX "email_tenant_time_idx" ON "email_sends" ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "email_status_time_idx" ON "email_sends" ("status","created_at");--> statement-breakpoint
CREATE INDEX "native_jobs_tenant_idx" ON "native_jobs" ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "native_jobs_deadline_idx" ON "native_jobs" ("status","deadline_at");--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_tenant_id_credit_accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "credit_accounts"("tenant_id");--> statement-breakpoint
ALTER TABLE "credit_reservations" ADD CONSTRAINT "credit_reservations_tenant_id_credit_accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "credit_accounts"("tenant_id");
-- Triggers of every domain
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
CREATE TRIGGER ledger_guard BEFORE INSERT ON credit_ledger FOR EACH ROW EXECUTE FUNCTION credit_ledger_guard();
CREATE OR REPLACE FUNCTION credit_ledger_balance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN UPDATE credit_accounts SET balance = balance + NEW.amount WHERE tenant_id = NEW.tenant_id; RETURN NEW; END; $$;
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
CREATE TRIGGER reservation_cap BEFORE INSERT ON credit_reservations FOR EACH ROW EXECUTE FUNCTION credit_reservation_cap();
CREATE OR REPLACE FUNCTION credit_usage_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account credit_accounts%ROWTYPE; held_amount bigint; month_start bigint;
BEGIN
  SELECT * INTO account FROM credit_accounts WHERE tenant_id = NEW.tenant_id FOR UPDATE;
  SELECT amount INTO held_amount FROM credit_reservations WHERE tenant_id = NEW.tenant_id AND id = NEW.reservation_id AND state = 'held';
  IF held_amount IS NOT NULL AND NEW.amount <= held_amount THEN
    RETURN NEW;
  END IF;
  month_start := (extract(epoch FROM date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') * 1000)::bigint;
  IF account.spend_cap IS NOT NULL AND
    COALESCE((SELECT SUM(amount) FROM usage_records WHERE tenant_id = NEW.tenant_id AND created_at >= month_start), 0) +
    COALESCE((SELECT SUM(amount) FROM credit_reservations WHERE tenant_id = NEW.tenant_id AND state = 'held' AND id <> NEW.reservation_id), 0) + NEW.amount > account.spend_cap
    THEN RAISE EXCEPTION 'spend cap exceeded'; END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER usage_cap BEFORE INSERT ON usage_records FOR EACH ROW EXECUTE FUNCTION credit_usage_cap();
CREATE OR REPLACE FUNCTION immutable_credit_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'immutable financial history'; END; $$;
CREATE TRIGGER ledger_no_update BEFORE UPDATE OR DELETE ON credit_ledger FOR EACH ROW EXECUTE FUNCTION immutable_credit_record();
CREATE TRIGGER usage_no_update BEFORE UPDATE OR DELETE ON usage_records FOR EACH ROW EXECUTE FUNCTION immutable_credit_record();
CREATE TRIGGER reversals_no_update BEFORE UPDATE OR DELETE ON credit_reversals FOR EACH ROW EXECUTE FUNCTION immutable_credit_record();

CREATE OR REPLACE FUNCTION metered_funding_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM budget_fundings WHERE tenant_id=NEW.tenant_id AND reservation_id=NEW.reservation_id) THEN RETURN NULL; END IF;
 IF NEW.amount<=0 OR NOT EXISTS(SELECT 1 FROM credit_reservations WHERE tenant_id=NEW.tenant_id AND id=NEW.reservation_id AND amount=NEW.amount AND state='held') THEN RAISE EXCEPTION 'funding requires a matching credit hold'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER funding_guard BEFORE INSERT ON budget_fundings FOR EACH ROW EXECUTE FUNCTION metered_funding_guard();
CREATE OR REPLACE FUNCTION metered_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'immutable metered audit'; END; $$;
CREATE TRIGGER funding_no_update BEFORE UPDATE OR DELETE ON budget_fundings FOR EACH ROW EXECUTE FUNCTION metered_immutable();
CREATE TRIGGER metered_action_no_delete BEFORE DELETE ON metered_actions FOR EACH ROW EXECUTE FUNCTION metered_immutable();
CREATE TRIGGER metered_action_final BEFORE UPDATE ON metered_actions FOR EACH ROW WHEN(OLD.state='recorded') EXECUTE FUNCTION metered_immutable();
CREATE TRIGGER budget_policy_final BEFORE UPDATE ON job_budgets FOR EACH ROW WHEN(OLD.policy IS DISTINCT FROM NEW.policy OR OLD.deadline_at IS DISTINCT FROM NEW.deadline_at) EXECUTE FUNCTION metered_immutable();
CREATE TRIGGER budget_request_final BEFORE UPDATE ON budget_requests FOR EACH ROW WHEN(OLD.status!='pending') EXECUTE FUNCTION metered_immutable();
CREATE TRIGGER budget_request_no_delete BEFORE DELETE ON budget_requests FOR EACH ROW EXECUTE FUNCTION metered_immutable();

-- Notifications are wakeups. Durable rows and per-consumer receipts are authoritative.
CREATE OR REPLACE FUNCTION tx_outbox_notify() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify(CASE WHEN TG_TABLE_SCHEMA = 'public' THEN 'outbox_new_event' ELSE 'outbox_' || md5(TG_TABLE_SCHEMA) END, '');
  RETURN NULL;
END; $$;
CREATE TRIGGER tx_outbox_insert_notify AFTER INSERT ON domain_events
FOR EACH STATEMENT EXECUTE FUNCTION tx_outbox_notify();
